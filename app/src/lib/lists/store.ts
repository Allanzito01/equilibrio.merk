import type { ListOp, ListsSnapshot } from '../api-types';
import { friendlyError } from '../errors';
import type { ListsBackend } from './backend';
import { applyOps, applyOpsLenient, emptySnapshot, isLiveItem, MAX_OPS, OpError } from './ops';

/*
 * Listas no aparelho + fila de alterações (modo sem internet).
 *  - O último retrato do servidor e a fila ficam no localStorage, ligados ao usuário.
 *  - A tela mostra: retrato do servidor + fila aplicada por cima (atualização otimista).
 *  - A fila é enviada em lotes (até 200 ops) ao voltar a conexão (online/visibilitychange),
 *    a cada alteração e, sem conexão, de tempos em tempos. As ops são idempotentes: reenviar
 *    um lote que talvez tenha chegado não repete efeitos.
 *  - Lote recusado (ok:false): descarta SÓ a op do opIndex (com aviso) e reenvia as outras.
 *    Resposta fora do envelope: descarta o lote com aviso. Falha de rede: mantém tudo.
 *  - Finalizar exige internet (não entra na fila).
 *  - Ao sair da conta, cache e fila são apagados (clearListsStorage, chamado pelo AuthProvider).
 */

export const CACHE_KEY = 'equilibrio-merk-lists-cache';
export const QUEUE_KEY = 'equilibrio-merk-lists-queue';
export const RETRY_MS = 20_000;

export interface Notice {
  id: number;
  text: string;
}

export interface ListsState {
  /** Retrato visível (null = ainda carregando, sem cache). */
  view: ListsSnapshot | null;
  pending: number;
  /** false quando a última tentativa de falar com o servidor falhou por rede. */
  online: boolean;
  loadError: string | null;
  notices: Notice[];
}

export type MutateResult = { ok: true } | { ok: false; message: string };

interface Persisted<T> {
  owner: string;
  data: T;
}

function read<T>(key: string, owner: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Persisted<T>;
    return parsed.owner === owner ? parsed.data : null; // cache de outra conta: ignora
  } catch {
    return null;
  }
}

function write<T>(key: string, owner: string, data: T): void {
  try {
    localStorage.setItem(key, JSON.stringify({ owner, data } satisfies Persisted<T>));
  } catch {
    /* armazenamento cheio/indisponível: segue só em memória */
  }
}

/** Apaga o cache e a fila das listas (ao sair da conta). */
export function clearListsStorage(): void {
  localStorage.removeItem(CACHE_KEY);
  localStorage.removeItem(QUEUE_KEY);
}

/** Quantas alterações aguardam envio no aparelho (para avisar antes de sair). */
export function pendingInStorage(): number {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Persisted<unknown[]>) : null;
    return Array.isArray(parsed?.data) ? parsed.data.length : 0;
  } catch {
    return 0;
  }
}

/** uuid v4 gerado no aparelho (permite criar offline). */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

export const OFFLINE_FINALIZE = 'Para finalizar a compra é preciso estar com internet. Suas alterações continuam salvas no aparelho.';

export class ListsStore {
  private server: ListsSnapshot | null;
  private queue: ListOp[];
  private state: ListsState;
  private listeners = new Set<() => void>();
  private flushing: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private noticeSeq = 0;
  private detach: (() => void) | null = null;

  constructor(
    private owner: string,
    private backend: ListsBackend,
    private now: () => string = () => new Date().toISOString(),
  ) {
    this.server = read<ListsSnapshot>(CACHE_KEY, owner);
    this.queue = read<ListOp[]>(QUEUE_KEY, owner) ?? [];
    this.state = { view: null, pending: 0, online: !isOffline(), loadError: null, notices: [] };
    this.recompute();
  }

  /* ---------- assinatura (useSyncExternalStore) ---------- */

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = (): ListsState => this.state;

  private set(patch: Partial<ListsState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((fn) => fn());
  }

  private recompute(): void {
    const base = this.server ?? (this.queue.length ? emptySnapshot() : null);
    const view = base ? applyOpsLenient(base, this.queue, this.now()) : null;
    this.set({ view, pending: this.queue.length });
  }

  private persist(): void {
    if (this.stopped) return;
    if (this.server) write(CACHE_KEY, this.owner, this.server);
    write(QUEUE_KEY, this.owner, this.queue);
  }

  private notify(text: string): void {
    this.noticeSeq += 1;
    this.set({ notices: [...this.state.notices, { id: this.noticeSeq, text }] });
  }

  dismissNotice(id: number): void {
    this.set({ notices: this.state.notices.filter((n) => n.id !== id) });
  }

  /* ---------- ciclo de vida ---------- */

  /** Carrega do servidor, envia a fila e passa a ouvir a volta da conexão. */
  start(): void {
    this.stopped = false; // o StrictMode do React chama start → stop → start
    this.detach?.();
    const onOnline = () => void this.sync();
    const onOffline = () => this.set({ online: false });
    const onVisible = () => {
      if (document.visibilityState === 'visible') void this.sync();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    this.detach = () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
    void this.sync();
  }

  stop(): void {
    this.stopped = true;
    this.detach?.();
    this.detach = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  /** Envia a fila (se houver) e relê o servidor. */
  async sync(): Promise<void> {
    if (this.queue.length) await this.flush();
    else await this.refresh();
  }

  async refresh(): Promise<void> {
    const result = await this.backend.fetchAll();
    if (this.stopped) return;
    if (result.kind === 'ok') {
      this.server = result.snapshot;
      this.persist();
      this.set({ online: true, loadError: null });
      this.recompute();
    } else if (result.kind === 'network') {
      this.set({ online: false });
      this.scheduleRetry();
    } else if (!this.state.view) {
      this.set({ loadError: result.message });
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.stopped) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.sync();
    }, RETRY_MS);
  }

  /* ---------- fila ---------- */

  flush(): Promise<void> {
    if (!this.flushing) {
      this.flushing = this.runFlush().finally(() => {
        this.flushing = null;
      });
    }
    return this.flushing;
  }

  private async runFlush(): Promise<void> {
    let changed = false;
    while (this.queue.length && !this.stopped) {
      const batch = this.queue.slice(0, MAX_OPS);
      const result = await this.backend.send(batch);
      if (this.stopped) return;
      if (result.kind === 'network') {
        this.set({ online: false });
        this.scheduleRetry();
        break;
      }
      changed = true;
      if (result.kind === 'ok') {
        this.queue = this.queue.slice(batch.length);
        // Até a releitura chegar, o retrato local já inclui o que o servidor aceitou (sem "piscar").
        this.server = applyOpsLenient(this.server ?? emptySnapshot(), batch, this.now());
        this.set({ online: true });
      } else if (result.kind === 'rejected' && result.opIndex >= 0 && result.opIndex < batch.length) {
        this.queue = this.queue.filter((_, i) => i !== result.opIndex);
        this.notify(`Uma alteração não pôde ser salva e foi desfeita: ${friendlyError({ code: result.code as never, message: result.message })}`);
      } else {
        this.queue = this.queue.slice(batch.length);
        this.notify(
          batch.length === 1
            ? 'Uma alteração não pôde ser salva e foi desfeita.'
            : `${batch.length} alterações não puderam ser salvas e foram desfeitas.`,
        );
      }
      this.persist();
      this.recompute();
    }
    if (changed && !this.stopped) await this.refresh();
  }

  /**
   * Aplica alterações: confere as regras na hora (mesmas do servidor), mostra o resultado,
   * guarda na fila e tenta enviar. Funciona sem internet.
   */
  mutate(ops: ListOp[]): MutateResult {
    const view = this.state.view ?? emptySnapshot();
    try {
      applyOps(view, ops, { now: this.now() });
    } catch (error) {
      const message = error instanceof OpError ? error.message : 'Não foi possível fazer essa alteração.';
      return { ok: false, message };
    }
    this.queue = [...this.queue, ...ops];
    this.persist();
    this.recompute();
    void this.flush();
    return { ok: true };
  }

  /** Finaliza a compra (precisa de internet). Devolve o id da compra gravada no histórico. */
  async finalize(listId: string, reuse: boolean): Promise<{ ok: true; purchaseId: string } | { ok: false; message: string }> {
    if (isOffline()) return { ok: false, message: OFFLINE_FINALIZE };
    const view = this.state.view;
    if (!view) return { ok: false, message: 'Suas listas ainda estão carregando.' };
    const hasChecked = view.items.some((i) => i.listId === listId && i.checked && isLiveItem(view, i));
    if (!hasChecked) return { ok: false, message: 'Marque pelo menos 1 item antes de finalizar a compra.' };
    await this.flush();
    if (this.queue.length) return { ok: false, message: OFFLINE_FINALIZE };
    const purchaseId = newId();
    const op: ListOp = { op: 'list.finalize', id: listId, purchaseId, reuse };
    const result = await this.backend.send([op]);
    if (result.kind === 'network') {
      this.set({ online: false });
      return { ok: false, message: OFFLINE_FINALIZE };
    }
    if (result.kind === 'rejected') return { ok: false, message: friendlyError({ code: result.code as never, message: result.message }) };
    if (result.kind === 'failed') return { ok: false, message: 'Não foi possível finalizar a compra. Tente de novo.' };
    await this.refresh();
    return { ok: true, purchaseId };
  }
}
