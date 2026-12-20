import type { ListOp, ListsSnapshot } from '../api-types';
import { friendlyError } from '../errors';
import type { ListsBackend } from './backend';
import { applyOps, applyOpsLenient, emptySnapshot, isLiveItem, OpError } from './ops';

/*
 * Listas no aparelho + fila de alterações (modo sem internet).
 *  - O último retrato do servidor e a fila ficam no localStorage, ligados ao usuário.
 *  - A tela mostra: retrato do servidor + fila aplicada por cima (atualização otimista).
 *  - A fila é enviada em lotes de até 50 ops a cada alteração, ao voltar a conexão (online),
 *    ao voltar para a aba (visibilitychange) e, enquanto falhar, com espera crescente
 *    (5 s, 15 s, 60 s e depois a cada 5 min). As ops são idempotentes: reenviar um lote que
 *    talvez tenha chegado não repete efeitos.
 *  - QA-17: só sai da fila a op que o servidor apontou como inválida (ok:false + opIndex +
 *    invalid_input/not_found/limit_reached/nothing_checked), com aviso; as outras são reenviadas.
 *    batch_too_large (orçamento de linhas do lote) com opIndex k > 0 divide o lote em ops[0..k-1]
 *    e o resto, sem descartar nada; com k = 0, descarta a op com aviso.
 *    Qualquer outra falha (rede, 401, 403, 408, 429, 5xx, internal, rate_limited, forbidden sem
 *    opIndex, resposta estranha) MANTÉM a fila. 401: renova a sessão e reenvia; se a sessão
 *    acabou de vez, avisa o app (onSessionEnded), que sai guardando as pendências.
 *    Depois de 10 falhas seguidas, mostra um aviso fixo (nada é apagado).
 *  - Finalizar exige internet (não entra na fila) e reusa o mesmo purchaseId até dar certo.
 *  - Sair pelo botão apaga cache e fila. Sessão que acaba sozinha (QA-20) apaga o cache e só
 *    guarda a fila se houver pendências, até o MESMO usuário entrar; outra conta apaga tudo.
 */

export const CACHE_KEY = 'equilibrio-merk-lists-cache';
export const QUEUE_KEY = 'equilibrio-merk-lists-queue';
/** Lote máximo enviado ao servidor (o banco aceita 200; 50 reduz o peso de cada chamada — QA-18). */
export const BATCH_SIZE = 50;
/** Espera entre tentativas: 5 s, 15 s, 60 s e depois a cada 5 min. */
export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000] as const;
/** Falhas seguidas até o aviso fixo de "não foi possível enviar". */
export const STUCK_AFTER = 10;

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
  /** Falhou STUCK_AFTER vezes seguidas: mostrar que as alterações continuam guardadas. */
  stuck: boolean;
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

/**
 * Apaga o cache e a fila das listas. `keepPending`: sessão que acabou sozinha (QA-20) — se a
 * fila tiver alterações não enviadas, ela fica (só ela) até o mesmo usuário entrar de novo.
 */
export function clearListsStorage(options: { keepPending?: boolean } = {}): void {
  localStorage.removeItem(CACHE_KEY);
  if (options.keepPending && pendingInStorage() > 0) return;
  localStorage.removeItem(QUEUE_KEY);
}

/** Dono gravado numa chave (null = vazia ou ilegível). */
function storedOwner(key: string): string | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? ((JSON.parse(raw) as Persisted<unknown>).owner ?? null) : null;
  } catch {
    return null;
  }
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
  private failStreak = 0;
  /** Última tentativa de finalizar sem resposta: reusa o purchaseId (QA-22). */
  private finalizeAttempt: { listId: string; purchaseId: string } | null = null;
  /** Chamado quando a sessão acabou de vez (401 e o refresh recusado). */
  private onSessionEnded: (() => void) | null = null;

  constructor(
    private owner: string,
    private backend: ListsBackend,
    private now: () => string = () => new Date().toISOString(),
  ) {
    // O que for de outra conta neste aparelho é apagado (QA-20).
    for (const key of [CACHE_KEY, QUEUE_KEY]) {
      const other = storedOwner(key);
      if (other !== null && other !== owner) localStorage.removeItem(key);
    }
    this.server = read<ListsSnapshot>(CACHE_KEY, owner);
    this.queue = read<ListOp[]>(QUEUE_KEY, owner) ?? [];
    this.state = { view: null, pending: 0, online: !isOffline(), loadError: null, notices: [], stuck: false };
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

  /** O app avisa como sair quando a sessão acaba de vez (QA-17); devolve como desligar. */
  setSessionEndedHandler(fn: (() => void) | null): () => void {
    this.onSessionEnded = fn;
    return () => {
      if (this.onSessionEnded === fn) this.onSessionEnded = null;
    };
  }

  dismissNotice(id: number): void {
    this.set({ notices: this.state.notices.filter((n) => n.id !== id) });
  }

  /* ---------- ciclo de vida ---------- */

  /** Carrega do servidor, envia a fila e passa a ouvir a volta da conexão. */
  start(): void {
    this.stopped = false; // o StrictMode do React chama start → stop → start
    this.detach?.();
    const onOnline = () => this.retryNow();
    const onOffline = () => this.set({ online: false });
    const onVisible = () => {
      if (document.visibilityState === 'visible') this.retryNow();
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

  /** Conexão voltou / aba visível: tenta já, sem esperar o próximo intervalo. */
  private retryNow(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    void this.sync();
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.stopped) return;
    const delay = BACKOFF_MS[Math.min(Math.max(this.failStreak, 1), BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.sync();
    }, delay);
  }

  /** Mais uma falha seguida ao enviar: espera crescente e, depois de 10, o aviso fixo. */
  private failed(patch: Partial<ListsState> = {}): void {
    this.failStreak += 1;
    this.set({ ...patch, stuck: this.failStreak >= STUCK_AFTER });
    this.scheduleRetry();
  }

  private succeeded(): void {
    this.failStreak = 0;
    if (this.state.stuck || !this.state.online) this.set({ stuck: false, online: true });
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
    let refreshedAuth = false;
    let size = BATCH_SIZE;
    while (this.queue.length && !this.stopped) {
      const batch = this.queue.slice(0, size);
      const result = await this.backend.send(batch);
      if (this.stopped) return;

      if (result.kind === 'network') {
        this.failed({ online: false });
        break;
      }
      if (result.kind === 'auth') {
        const refreshed = refreshedAuth || !this.backend.refreshAuth ? 'retry' : await this.backend.refreshAuth();
        refreshedAuth = true;
        if (this.stopped) return;
        if (refreshed === 'ok') continue; // token novo: reenvia o mesmo lote
        if (refreshed === 'ended') {
          this.onSessionEnded?.(); // o app sai guardando a fila (QA-20)
          break;
        }
        this.failed();
        break;
      }
      if (result.kind === 'retry') {
        this.failed();
        break;
      }

      if (result.kind === 'rejected' && result.code === 'batch_too_large' && result.opIndex > 0 && result.opIndex < batch.length) {
        // Orçamento de 3000 linhas do lote (QA-18): manda ops[0..k-1] num lote e continua da
        // op k em outro, sem descartar nada. Com k = 0 (uma op sozinha estoura), ela sai abaixo.
        size = result.opIndex;
        continue;
      }

      changed = true;
      this.succeeded();
      size = BATCH_SIZE;
      if (result.kind === 'ok') {
        this.queue = this.queue.slice(batch.length);
        // Até a releitura chegar, o retrato local já inclui o que o servidor aceitou (sem "piscar").
        this.server = applyOpsLenient(this.server ?? emptySnapshot(), batch, this.now());
      } else if (result.opIndex < batch.length) {
        // O servidor apontou UMA op inválida: só ela sai; as outras (nada foi aplicado) voltam a ir.
        this.queue = this.queue.filter((_, i) => i !== result.opIndex);
        this.notify(`Uma alteração não pôde ser salva e foi desfeita: ${friendlyError({ code: result.code as never, message: result.message })}`);
      } else {
        // opIndex fora do lote enviado: resposta incoerente; não apaga nada e tenta depois.
        this.failed();
        break;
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
    // Mesma compra até dar certo: se a resposta anterior se perdeu, o servidor reconhece o id (QA-22).
    if (this.finalizeAttempt?.listId !== listId) this.finalizeAttempt = { listId, purchaseId: newId() };
    const { purchaseId } = this.finalizeAttempt;
    const op: ListOp = { op: 'list.finalize', id: listId, purchaseId, reuse };
    let result = await this.backend.send([op]);
    if (result.kind === 'auth' && this.backend.refreshAuth) {
      const refreshed = await this.backend.refreshAuth();
      if (refreshed === 'ok') result = await this.backend.send([op]);
      else if (refreshed === 'ended') {
        this.onSessionEnded?.();
        return { ok: false, message: 'Sua sessão terminou. Entre de novo para finalizar a compra.' };
      }
    }
    if (result.kind === 'network') {
      this.set({ online: false });
      return { ok: false, message: OFFLINE_FINALIZE };
    }
    if (result.kind === 'rejected') {
      this.finalizeAttempt = null; // recusada de verdade: nada foi gravado
      return { ok: false, message: friendlyError({ code: result.code as never, message: result.message }) };
    }
    if (result.kind !== 'ok') {
      return { ok: false, message: 'Não foi possível finalizar a compra agora. Tente de novo em instantes; nada se perde.' };
    }
    this.finalizeAttempt = null;
    await this.refresh();
    return { ok: true, purchaseId };
  }
}
