import type { ItemSuggestion, ListOp, ListsSnapshot, PriceSummaryRow, ShareStatus } from '../api-types';
import { friendlyError } from '../errors';
import type { ListsBackend } from './backend';
import { applyOps, applyOpsLenient, emptySnapshot, isLiveItem, OpError, withCleanNames, withDefaults } from './ops';
import { PRICE_SUMMARY_MAX_KEYS, SUGGESTION_PREFIX_MAX } from './prices';
import { learnFromOps, type CategoryMemory } from '../categories/group';
import { registerPendingSender } from '../pwa/pending';

/*
 * Listas no aparelho + fila de alterações (modo sem internet).
 *  - O último retrato do servidor e a fila ficam no localStorage, ligados à CONTA (user.id, o
 *    `sub` do JWT — QA-25; a chave antiga, por username, é migrada para o mesmo usuário).
 *  - A tela mostra: retrato do servidor + fila aplicada por cima (atualização otimista).
 *  - Toda op entra na fila com o nome já limpo (cleanName, igual ao banco — QA-26).
 *  - Envio (QA-27): as alterações são juntadas — 700 ms depois do último toque, no máximo 1 s
 *    depois da primeira pendente, e no máximo 1 envio por segundo. Também ao voltar a conexão
 *    (online) ou a aba (visibilitychange) e, enquanto falhar, com espera crescente (5 s, 15 s,
 *    60 s e depois a cada 5 min). `rate_limited` espera a janela de 60 s e não conta como falha.
 *    Lotes de até 50 ops; as ops são idempotentes (reenviar não repete efeitos).
 *  - HTTP 400/413/422 fora do envelope (o PostgREST recusou o corpo antes da RPC — QA-26):
 *    lote > 1 → envia a metade da frente até isolar; 1 op → ela sai com aviso de op inválida.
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
 *    A fila guardada vale 30 dias (QA-25): depois disso é apagada ao abrir o app.
 *  - Parte 3: o resumo de preços (price_summary) fica em cache POR LISTA, da mesma conta, e é
 *    atualizado ao abrir a lista com internet; sem internet, a tela usa o cache e mostra a data.
 *    Sugestões (item_suggestions) só com internet; qualquer falha = sem sugestões.
 *  - Parte 4: gerar/cancelar o link (share.create/share.cancel) só com internet, fora da fila.
 *    O código do link volta uma única vez e vai direto para a tela (não fica no estado nem no
 *    aparelho). A situação do link (share_status) fica só em memória.
 *  - A mesma loja serve à tela de quem recebe o link (`keys` próprias e outro "servidor"): a fila
 *    dele segue as mesmas regras (QA-17/26/28), presa à sessão do link.
 */

/** Onde a loja guarda o cache, a fila e o resumo de preços no aparelho. */
export interface StoreKeys {
  cache: string;
  queue: string;
  prices: string;
  /** Grupos automáticos: memória item → grupo da conta (só o dono; o link não tem). */
  categories?: string;
}

export const CACHE_KEY = 'equilibrio-merk-lists-cache';
export const QUEUE_KEY = 'equilibrio-merk-lists-queue';
/** Parte 3: resumo de preços por lista (sai junto com o cache das listas). */
export const PRICES_KEY = 'equilibrio-merk-lists-prices';
export const CATEGORIES_KEY = 'equilibrio-merk-lists-categories';
export const OWNER_KEYS: StoreKeys = { cache: CACHE_KEY, queue: QUEUE_KEY, prices: PRICES_KEY, categories: CATEGORIES_KEY };
/** Listas com resumo de preços guardado no aparelho (as mais recentes ficam). */
export const PRICE_CACHE_LISTS = 50;
/** Lote máximo enviado ao servidor (o banco aceita 200; 50 reduz o peso de cada chamada — QA-18). */
export const BATCH_SIZE = 50;
/** Espera entre tentativas: 5 s, 15 s, 60 s e depois a cada 5 min. */
export const BACKOFF_MS = [5_000, 15_000, 60_000, 300_000] as const;
/** Falhas seguidas até o aviso fixo de "não foi possível enviar". */
export const STUCK_AFTER = 10;
/** Juntar toques (QA-27): espera depois do último, teto desde o primeiro e intervalo mínimo entre envios. */
export const DEBOUNCE_MS = 700;
export const MAX_WAIT_MS = 1_000;
export const MIN_INTERVAL_MS = 1_000;
/** Janela do limite de 60 lotes/min do banco: com `rate_limited`, espera ela acabar. */
export const RATE_WINDOW_MS = 60_000;
/** Prazo para enviar as pendências ao tocar em "Sair" (QA-29). */
export const SIGN_OUT_SEND_MS = 3_000;
/** Validade da fila guardada depois que a sessão acaba sozinha (QA-25). */
export const KEPT_QUEUE_MS = 30 * 24 * 60 * 60 * 1000;

export interface Notice {
  id: number;
  text: string;
}

/** Resumo de preços de uma lista. `fresh` = veio do servidor nesta sessão (senão, é o cache). */
export interface PriceCache {
  at: string;
  rows: PriceSummaryRow[];
  fresh: boolean;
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
  /** Parte 3: resumo de preços por lista (id da lista → resumo). */
  prices: Record<string, PriceCache>;
  /** Parte 4: situação do link de cada lista (só em memória; null = sem link). */
  shares: Record<string, ShareStatus | null>;
  /** Grupos automáticos: memória da conta (chave do item → grupo), do servidor ou do cache. */
  categories: CategoryMemory;
}

/** Resultado de gerar o link: o código só existe aqui (a tela mostra e esquece). */
export type ShareCreateResult = { ok: true; code: string } | { ok: false; message: string };

export type MutateResult = { ok: true } | { ok: false; message: string };

/** Formato gravado. `v: 2` = dono é o user.id; sem `v` = formato antigo (dono = username). */
interface Persisted<T> {
  v?: 2;
  owner: string;
  /** Quando a sessão acabou com a fila guardada (QA-25: vale 30 dias). */
  keptAt?: number;
  data: T;
}

function parse(key: string): Persisted<unknown> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Persisted<unknown> | null;
    return parsed && typeof parsed === 'object' && typeof parsed.owner === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function read<T>(key: string, owner: string): T | null {
  const parsed = parse(key);
  return parsed?.v === 2 && parsed.owner === owner ? (parsed.data as T) : null; // de outra conta: ignora
}

function write<T>(key: string, owner: string, data: T, keptAt?: number): void {
  try {
    const value: Persisted<T> = keptAt === undefined ? { v: 2, owner, data } : { v: 2, owner, keptAt, data };
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* armazenamento cheio/indisponível: segue só em memória */
  }
}

const expired = (p: Persisted<unknown>, now: number) => typeof p.keptAt === 'number' && now - p.keptAt > KEPT_QUEUE_MS;

/**
 * Ao abrir a loja de uma conta: o que for de OUTRA conta sai do aparelho (QA-20/25); o formato
 * antigo (dono = username) é migrado se for do mesmo usuário; fila guardada vencida sai.
 */
function adoptStorage(userId: string, username: string | undefined, now: number, keys: StoreKeys): void {
  for (const key of [keys.cache, keys.queue, keys.prices, keys.categories]) {
    if (!key) continue;
    const stored = parse(key);
    if (!stored) {
      localStorage.removeItem(key);
      continue;
    }
    const legacy = stored.v !== 2;
    const mine = legacy ? username !== undefined && stored.owner === username : stored.owner === userId;
    if (!mine || expired(stored, now)) localStorage.removeItem(key);
    else if (legacy) write(key, userId, stored.data, stored.keptAt);
  }
}

/** Ao abrir o app: a fila guardada há mais de 30 dias é apagada (QA-25). */
export function expireKeptQueue(now: number = Date.now()): void {
  const stored = parse(QUEUE_KEY);
  if (!stored) return;
  if (expired(stored, now)) localStorage.removeItem(QUEUE_KEY);
  else if (stored.v !== 2 && stored.keptAt === undefined) {
    // Fila do formato antigo, sem data: passa a contar os 30 dias a partir de agora.
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ ...stored, keptAt: now }));
  }
}

/**
 * Apaga o cache e a fila das listas. `keepPending`: sessão que acabou sozinha (QA-20) — se a
 * fila tiver alterações não enviadas, ela fica (só ela, por 30 dias) até o mesmo usuário entrar.
 */
export function clearListsStorage(options: { keepPending?: boolean; now?: number } = {}): void {
  localStorage.removeItem(CACHE_KEY);
  localStorage.removeItem(PRICES_KEY);
  localStorage.removeItem(CATEGORIES_KEY);
  const stored = options.keepPending && pendingInStorage() > 0 ? parse(QUEUE_KEY) : null;
  if (!stored) {
    localStorage.removeItem(QUEUE_KEY);
    return;
  }
  if (stored.keptAt === undefined) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ ...stored, keptAt: options.now ?? Date.now() }));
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
/** Recusas do servidor ao gerar/cancelar o link que a tela explica (o resto: "tente de novo"). */
const SHARE_SHOWN_CODES: ReadonlySet<string> = new Set(['forbidden', 'rate_limited', 'limit_reached', 'not_found', 'invalid_input']);
export const OFFLINE_SHARE = 'Para gerar ou cancelar o link é preciso estar com internet.';

export class ListsStore {
  private server: ListsSnapshot | null;
  private queue: ListOp[];
  private state: ListsState;
  private listeners = new Set<() => void>();
  private flushing: Promise<void> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Envio agendado (juntar toques, intervalo mínimo, janela do rate_limited). */
  private sendTimer: ReturnType<typeof setTimeout> | null = null;
  private firstPendingAt: number | null = null;
  private lastOkAt = Number.NEGATIVE_INFINITY;
  private rateLimitedUntil = 0;
  private owner: string;
  private stopped = false;
  private noticeSeq = 0;
  private detach: (() => void) | null = null;
  private failStreak = 0;
  /** Última tentativa de finalizar sem resposta: reusa o purchaseId (QA-22). */
  private finalizeAttempt: { listId: string; purchaseId: string } | null = null;
  /** Chamado quando a sessão acabou de vez (401 e o refresh recusado). */
  private onSessionEnded: (() => void) | null = null;

  /**
   * `account`: o user.id (texto) ou `{ userId, username }` — o username só serve para migrar a
   * chave antiga (QA-25).
   */
  private keys: StoreKeys;

  /**
   * `options.keys`: onde guardar no aparelho (a tela do link usa chaves próprias, separadas da
   * conta — Parte 4).
   */
  constructor(
    account: string | { userId: string; username?: string },
    private backend: ListsBackend,
    private now: () => string = () => new Date().toISOString(),
    options: { keys?: StoreKeys } = {},
  ) {
    const { userId, username } = typeof account === 'string' ? { userId: account, username: undefined } : account;
    this.owner = userId;
    this.keys = options.keys ?? OWNER_KEYS;
    adoptStorage(userId, username, Date.now(), this.keys);
    const cached = read<ListsSnapshot>(this.keys.cache, userId);
    this.server = cached ? withDefaults(cached) : null; // cache salvo antes da Parte 3 não tem mercados
    this.queue = read<ListOp[]>(this.keys.queue, userId) ?? [];
    const prices: Record<string, PriceCache> = {};
    for (const [listId, entry] of Object.entries(read<Record<string, Omit<PriceCache, 'fresh'>>>(this.keys.prices, userId) ?? {})) {
      if (entry && typeof entry.at === 'string' && Array.isArray(entry.rows)) prices[listId] = { at: entry.at, rows: entry.rows, fresh: false };
    }
    const categories = this.keys.categories ? read<Record<string, string>>(this.keys.categories, userId) : null;
    this.state = {
      view: null,
      pending: 0,
      online: !isOffline(),
      loadError: null,
      notices: [],
      stuck: false,
      prices,
      shares: {},
      categories: categories && typeof categories === 'object' ? categories : {},
    };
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
    if (this.server) write(this.keys.cache, this.owner, this.server);
    write(this.keys.queue, this.owner, this.queue);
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
    // Aviso de "Nova versão": espera esta fila antes de recarregar (lib/pwa/pending.ts).
    const unregister = registerPendingSender(this);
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
      unregister();
    };
    void this.sync();
  }

  stop(): void {
    this.stopped = true;
    this.detach?.();
    this.detach = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.clearSendTimer();
  }

  /** Envia a fila agora (se houver) e relê o servidor. */
  async sync(): Promise<void> {
    if (this.queue.length) await this.sendNow();
    else await this.refresh();
  }

  async refresh(): Promise<void> {
    const result = await this.backend.fetchAll();
    if (this.stopped) return;
    if (result.kind === 'ok') {
      this.server = withDefaults(result.snapshot);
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

  /** Conexão voltou / aba visível: tenta já (respeitando a janela do rate_limited). */
  private retryNow(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    if (this.queue.length && Date.now() < this.rateLimitedUntil) this.scheduleSend();
    else void this.sync();
  }

  /** Antes disso não se envia: 1 s depois do último envio aceito e fim da janela do rate_limited. */
  private earliestSend(): number {
    return Math.max(this.lastOkAt + MIN_INTERVAL_MS, this.rateLimitedUntil);
  }

  private clearSendTimer(): void {
    if (this.sendTimer) clearTimeout(this.sendTimer);
    this.sendTimer = null;
  }

  /** Agenda o envio juntando os toques (QA-27). */
  private scheduleSend(): void {
    if (this.stopped || !this.queue.length) return;
    const now = Date.now();
    if (this.firstPendingAt === null) this.firstPendingAt = now;
    const due = Math.max(Math.min(now + DEBOUNCE_MS, this.firstPendingAt + MAX_WAIT_MS), this.earliestSend());
    this.clearSendTimer();
    this.sendTimer = setTimeout(
      () => {
        this.sendTimer = null;
        void this.flush();
      },
      Math.max(0, due - now),
    );
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.stopped) return;
    const delay = BACKOFF_MS[Math.min(Math.max(this.failStreak, 1), BACKOFF_MS.length) - 1] ?? BACKOFF_MS[0];
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.sync();
    }, delay);
  }

  /**
   * Mais uma falha seguida ao enviar: espera crescente e, depois de 10, o aviso fixo — que só
   * aparece se houver mesmo uma nova tentativa agendada (QA-26).
   */
  private failed(patch: Partial<ListsState> = {}): void {
    this.failStreak += 1;
    this.scheduleRetry();
    this.set({ ...patch, stuck: this.failStreak >= STUCK_AFTER && this.retryTimer !== null });
  }

  private succeeded(): void {
    this.failStreak = 0;
    if (this.state.stuck || !this.state.online) this.set({ stuck: false, online: true });
  }

  /* ---------- fila ---------- */

  /**
   * Envia a fila, respeitando o ritmo (no máximo 1 envio por segundo e a janela do
   * rate_limited — QA-27): se ainda não pode, agenda e volta.
   */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.queue.length && Date.now() < this.earliestSend()) {
      this.scheduleSend();
      return Promise.resolve();
    }
    return this.sendNow();
  }

  /** Envia já, sem esperar o ritmo (pedido explícito: sync, finalizar). */
  private sendNow(): Promise<void> {
    if (!this.flushing) {
      this.clearSendTimer();
      this.flushing = this.runFlush().finally(() => {
        this.flushing = null;
        if (!this.queue.length) this.firstPendingAt = null;
      });
    }
    return this.flushing;
  }

  private async runFlush(): Promise<void> {
    let changed = false;
    let refreshedAuth = false;
    let size = BATCH_SIZE;
    // QA-28: um 400 numa op isolada só a descarta se o servidor estiver respondendo — já aceitou
    // algo neste envio (`healthy`) ou aceita a PRÓXIMA op mandada sozinha (`suspect`). Se a
    // próxima também levar 400, é erro do servidor: nada sai e vale a espera crescente.
    let healthy = false;
    let suspect = false;
    while (this.queue.length && !this.stopped) {
      const batch = suspect ? this.queue.slice(1, 2) : this.queue.slice(0, size);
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
      if (result.kind === 'retry' && result.code === 'rate_limited') {
        // 60 lotes/min: espera a janela acabar; não é falha (sem aviso de envio atrasado — QA-27).
        this.rateLimitedUntil = Date.now() + RATE_WINDOW_MS;
        this.scheduleSend();
        break;
      }
      if (result.kind === 'retry') {
        this.failed();
        break;
      }
      if (result.kind === 'bad_request') {
        if (suspect) {
          // A próxima op, sozinha, também levou 400: o problema é do servidor, não das ops.
          this.failed();
          break;
        }
        if (batch.length > 1) {
          // O PostgREST recusou o corpo (QA-26): manda a metade da frente até isolar a op.
          size = Math.floor(batch.length / 2);
          continue;
        }
        if (!healthy && this.queue.length > 1) {
          suspect = true; // confere com a próxima op antes de descartar esta
          continue;
        }
      }
      if (suspect) {
        // A RPC rodou para a próxima op (ok ou recusa no envelope): o servidor funciona, então a
        // op isolada que levou 400 é mesmo inválida e sai com aviso.
        suspect = false;
        this.queue = this.queue.slice(1);
        this.notify(`Uma alteração não pôde ser salva e foi desfeita: ${friendlyError({ code: 'invalid_input', message: '' })}`);
        if (result.kind !== 'ok') {
          changed = true;
          this.persist();
          this.recompute();
          continue; // a próxima op segue pelo caminho normal
        }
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
      if (result.kind !== 'bad_request') healthy = true;
      if (result.kind === 'ok') {
        this.lastOkAt = Date.now();
        this.queue = this.queue.slice(batch.length);
        // Até a releitura chegar, o retrato local já inclui o que o servidor aceitou (sem "piscar").
        this.server = applyOpsLenient(this.server ?? emptySnapshot(), batch, this.now());
      } else if (result.kind === 'bad_request') {
        // Uma op sozinha ainda recusada pelo PostgREST, com o servidor respondendo (ou sem outra
        // op para conferir): sai, com o aviso de op inválida.
        this.queue = this.queue.slice(1);
        this.notify(`Uma alteração não pôde ser salva e foi desfeita: ${friendlyError({ code: 'invalid_input', message: '' })}`);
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
   * "Sair" (QA-29): tenta enviar a fila já, passando por cima da espera do agrupamento, com
   * prazo. Durante a janela do rate_limited não força. Devolve quantas alterações sobraram.
   */
  async sendPendingNow(timeoutMs: number = SIGN_OUT_SEND_MS): Promise<number> {
    this.flushTimedOut = false;
    if (this.queue.length && Date.now() >= this.rateLimitedUntil) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      const deadline = new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, timeoutMs);
      });
      await Promise.race([this.sync(), deadline]);
      clearTimeout(timer);
      this.flushTimedOut = timedOut && this.queue.length > 0;
    }
    return this.queue.length;
  }

  /**
   * QA-47: o último `sendPendingNow` passou do prazo com um envio ainda em andamento — o que sobrou
   * pode ter chegado ao servidor (não dá para dizer "descartada").
   */
  get lastFlushUnconfirmed(): boolean {
    return this.flushTimedOut;
  }
  private flushTimedOut = false;

  /**
   * Aplica alterações: confere as regras na hora (mesmas do servidor), mostra o resultado,
   * guarda na fila e tenta enviar. Funciona sem internet.
   */
  mutate(input: ListOp[]): MutateResult {
    const view = this.state.view ?? emptySnapshot();
    const ops = withCleanNames(input); // o nome vai limpo, igual ao que foi validado (QA-26)
    try {
      applyOps(view, ops, { now: this.now() });
    } catch (error) {
      const message = error instanceof OpError ? error.message : 'Não foi possível fazer essa alteração.';
      return { ok: false, message };
    }
    this.queue = [...this.queue, ...ops];
    this.persist();
    this.recompute();
    // Grupos automáticos: o servidor aprende nas ops; aqui o cache acompanha na hora (otimista).
    if (this.keys.categories && this.state.view) this.learn(learnFromOps(view, this.state.view, ops));
    // Junta os toques (QA-27). Em espera de nova tentativa, o temporizador dela é que envia.
    if (!this.retryTimer) this.scheduleSend();
    return { ok: true };
  }

  /* ---------- Parte 3: preços e sugestões (leituras fora da fila) ---------- */

  /**
   * Atualiza o resumo de preços da lista (chaves de itemKey). Sem internet ou com falha, fica o
   * cache (a tela mostra "preços de <data>"); nada aqui derruba a tela.
   */
  async loadPrices(listId: string, keys: readonly string[]): Promise<void> {
    if (isOffline() || !this.backend.priceSummary) return;
    const unique = [...new Set(keys)].slice(0, PRICE_SUMMARY_MAX_KEYS);
    if (unique.length === 0) {
      if (!this.state.prices[listId]?.fresh) this.storePrices(listId, []);
      return;
    }
    const result = await this.backend.priceSummary(unique);
    if (this.stopped) return;
    if (result.kind === 'ok') this.storePrices(listId, result.data);
    else if (result.kind === 'network') this.set({ online: false });
  }

  /* ---------- grupos automáticos (memória da conta; leitura fora da fila) ---------- */

  /** Recarrega a memória item → grupo (item_categories). Sem internet ou com falha, fica o cache. */
  async loadCategories(): Promise<void> {
    if (!this.keys.categories || isOffline() || !this.backend.itemCategories) return;
    const result = await this.backend.itemCategories();
    if (this.stopped) return;
    if (result.kind === 'network') {
      this.set({ online: false });
      return;
    }
    if (result.kind !== 'ok') return;
    const memory: Record<string, string> = {};
    for (const row of result.data) if (!(row.itemKey in memory)) memory[row.itemKey] = row.group;
    this.storeCategories(memory);
  }

  private learn(pairs: [string, string][]): void {
    if (!pairs.length) return;
    const memory = { ...this.state.categories };
    for (const [key, group] of pairs) memory[key] = group;
    this.storeCategories(memory);
  }

  private storeCategories(memory: Record<string, string>): void {
    this.set({ categories: memory });
    if (this.stopped || !this.keys.categories) return;
    write(this.keys.categories, this.owner, memory);
  }

  private storePrices(listId: string, rows: PriceSummaryRow[]): void {
    const prices = { ...this.state.prices, [listId]: { at: new Date().toISOString(), rows, fresh: true } };
    this.set({ prices });
    if (this.stopped) return;
    const kept = Object.entries(prices)
      .sort(([, a], [, b]) => b.at.localeCompare(a.at))
      .slice(0, PRICE_CACHE_LISTS)
      .map(([id, { at, rows: r }]) => [id, { at, rows: r }]);
    write(this.keys.prices, this.owner, Object.fromEntries(kept));
  }

  /** Dono dos dados deste store (user id, ou `shopper:<id local>` na tela do link). */
  get ownerId(): string {
    return this.owner;
  }

  /** Pendências do aparelho (para quem recebe o link avisar antes de sair). */
  get pendingCount(): number {
    return this.queue.length;
  }

  /** Descarta a fila e para de enviar (sessão do link que morreu — D9). */
  discard(): void {
    this.stop();
    this.queue = [];
    this.recompute();
  }

  /* ---------- Parte 4: link compartilhado (dono; fora da fila) ---------- */

  /** Atualiza a situação do link da lista. Falha ou sem internet: fica a última conhecida. */
  async loadShare(listId: string): Promise<ShareStatus | null | undefined> {
    if (isOffline() || !this.backend.shareStatus) return this.state.shares[listId];
    const result = await this.backend.shareStatus(listId);
    if (this.stopped) return this.state.shares[listId];
    if (result.kind === 'ok') {
      this.set({ shares: { ...this.state.shares, [listId]: result.data } });
      return result.data;
    }
    if (result.kind === 'network') this.set({ online: false });
    return this.state.shares[listId];
  }

  /**
   * Envia share.create/share.cancel: antes, as pendências (a lista pode ainda não existir no
   * servidor). Renova a sessão num 401, como o finalizar.
   */
  private async sendShareOp(op: Parameters<NonNullable<ListsBackend['shareOp']>>[0]): Promise<{ ok: true; code: string | null } | { ok: false; message: string }> {
    if (!this.backend.shareOp || isOffline()) return { ok: false, message: OFFLINE_SHARE };
    if (this.queue.length) await this.sendNow();
    if (this.queue.length) return { ok: false, message: `${OFFLINE_SHARE} Suas alterações continuam salvas no aparelho.` };
    let result = await this.backend.shareOp(op);
    if (result.kind === 'auth' && this.backend.refreshAuth) {
      const refreshed = await this.backend.refreshAuth();
      if (refreshed === 'ok') result = await this.backend.shareOp(op);
      else if (refreshed === 'ended') {
        this.onSessionEnded?.();
        return { ok: false, message: 'Sua sessão terminou. Entre de novo.' };
      }
    }
    if (result.kind === 'ok') return { ok: true, code: result.shareCode };
    if (result.kind === 'network') {
      this.set({ online: false });
      return { ok: false, message: OFFLINE_SHARE };
    }
    if (result.kind === 'rejected' || (result.kind === 'retry' && SHARE_SHOWN_CODES.has(result.code))) {
      return { ok: false, message: friendlyError({ code: result.code as never, message: result.message }) };
    }
    if (result.kind === 'bad_request') return { ok: false, message: friendlyError({ code: 'invalid_input', message: '' }) };
    return { ok: false, message: 'Não foi possível falar com o servidor agora. Tente de novo em instantes.' };
  }

  /** Gera o link da lista (D1: cancela o anterior). O código volta só aqui, uma vez. */
  async createShare(listId: string): Promise<ShareCreateResult> {
    const result = await this.sendShareOp({ op: 'share.create', id: newId(), listId });
    if (!result.ok) return result;
    await this.loadShare(listId);
    if (!result.code) return { ok: false, message: 'O link foi gerado, mas a resposta veio incompleta. Gere outro.' };
    return { ok: true, code: result.code };
  }

  /** Cancela o link ativo da lista (quem tiver o link perde o acesso na hora). */
  async cancelShare(listId: string): Promise<MutateResult> {
    const result = await this.sendShareOp({ op: 'share.cancel', listId });
    if (!result.ok) return result;
    await this.loadShare(listId);
    return { ok: true };
  }

  /** Sugestões para o "Adicionar item" (D7): sem internet ou com falha → nenhuma. */
  async suggest(prefix: string): Promise<ItemSuggestion[]> {
    const length = Array.from(prefix.trim()).length;
    if (isOffline() || !this.backend.itemSuggestions || length < 1 || length > SUGGESTION_PREFIX_MAX) return [];
    const result = await this.backend.itemSuggestions(prefix.trim());
    return result.kind === 'ok' ? result.data : [];
  }

  /**
   * Finaliza a compra (precisa de internet). Devolve o id da compra gravada no histórico.
   * `marketId` (Parte 3): ausente = o mercado da lista; null = sem mercado; um id = esse.
   */
  async finalize(
    listId: string,
    reuse: boolean,
    marketId?: string | null,
  ): Promise<{ ok: true; purchaseId: string } | { ok: false; message: string }> {
    if (isOffline()) return { ok: false, message: OFFLINE_FINALIZE };
    const view = this.state.view;
    if (!view) return { ok: false, message: 'Suas listas ainda estão carregando.' };
    const hasChecked = view.items.some((i) => i.listId === listId && i.checked && isLiveItem(view, i));
    if (!hasChecked) return { ok: false, message: 'Marque pelo menos 1 item antes de finalizar a compra.' };
    if (this.queue.length) await this.sendNow();
    if (this.queue.length) return { ok: false, message: OFFLINE_FINALIZE };
    // Mesma compra até dar certo: se a resposta anterior se perdeu, o servidor reconhece o id (QA-22).
    if (this.finalizeAttempt?.listId !== listId) this.finalizeAttempt = { listId, purchaseId: newId() };
    const { purchaseId } = this.finalizeAttempt;
    const op: ListOp =
      marketId === undefined ? { op: 'list.finalize', id: listId, purchaseId, reuse } : { op: 'list.finalize', id: listId, purchaseId, reuse, marketId };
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
    if (result.kind === 'bad_request') {
      this.finalizeAttempt = null;
      return { ok: false, message: friendlyError({ code: 'invalid_input', message: '' }) };
    }
    if (result.kind !== 'ok') {
      return { ok: false, message: 'Não foi possível finalizar a compra agora. Tente de novo em instantes; nada se perde.' };
    }
    this.finalizeAttempt = null;
    await this.refresh();
    return { ok: true, purchaseId };
  }
}
