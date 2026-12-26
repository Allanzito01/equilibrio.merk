import { isMockEnabled } from '../api';
import type {
  ApplyOpsResponse,
  ItemSuggestion,
  ListItem,
  ListOp,
  ListSection,
  ListsSnapshot,
  Market,
  PriceSummaryRow,
  Purchase,
  PurchaseItem,
  ShareOwnerOp,
  ShareStatus,
  ShoppingList,
  Unit,
} from '../api-types';
import { isUnit } from './money';
import type { CategoryRow } from '../categories/group';
import { getSupabase } from '../supabase';

/*
 * Onde as listas moram no servidor. Leitura: select nas 4 tabelas (o RLS só devolve as do
 * próprio usuário). Escrita: SÓ pela RPC apply_list_ops. O modo simulado usa api-mock.
 */

export type FetchResult = { kind: 'ok'; snapshot: ListsSnapshot } | { kind: 'network' } | { kind: 'error'; message: string };

/** Códigos em que o servidor aponta UMA op inválida (com opIndex): só essa op sai da fila. */
export const DROP_CODES: ReadonlySet<string> = new Set(['invalid_input', 'not_found', 'limit_reached', 'nothing_checked', 'batch_too_large']);

export type SendResult =
  | { kind: 'ok' }
  /** Sem conexão (status 0 / aparelho offline): nada foi aplicado; tentar de novo depois. */
  | { kind: 'network' }
  /** 401: o token venceu ou foi revogado. Renovar a sessão e reenviar. */
  | { kind: 'auth' }
  /**
   * 400/413/422 FORA do envelope: o PostgREST recusou o corpo antes da RPC (ex.: \u0000 no
   * jsonb). Dividir o lote até isolar; com 1 op, ela é inválida (QA-26).
   */
  | { kind: 'bad_request'; status: number }
  /**
   * O servidor apontou uma op (DROP_CODES + opIndex): nada foi aplicado. Só ela sai — exceto
   * `batch_too_large` com opIndex > 0, que divide o lote sem descartar nada (QA-18).
   */
  | { kind: 'rejected'; code: string; message: string; opIndex: number }
  /**
   * Qualquer outra falha (403/408/429/5xx do gateway, `internal`, `rate_limited`, `forbidden`
   * sem opIndex, resposta fora do envelope): nada foi aplicado e NADA sai da fila.
   */
  | { kind: 'retry'; code: string; message: string };

export type RefreshResult = 'ok' | 'ended' | 'retry';

/**
 * Leituras da Parte 3 (price_summary, item_suggestions): fora da fila offline. `unavailable` =
 * qualquer outra falha (HTTP 400/22023 de entrada inválida, 5xx, resposta estranha): a tela
 * trata como "sem dados" e segue.
 */
export type ReadResult<T> = { kind: 'ok'; data: T } | { kind: 'network' } | { kind: 'unavailable' };

export interface ListsBackend {
  fetchAll(): Promise<FetchResult>;
  send(ops: ListOp[]): Promise<SendResult>;
  /**
   * Renova a sessão depois de um 401: 'ok' = pode reenviar; 'ended' = o servidor recusou o
   * refresh (sessão acabou de vez); 'retry' = não deu para saber agora (ex.: sem rede).
   */
  refreshAuth?(): Promise<RefreshResult>;
  /** Parte 3: último preço geral e por mercado das chaves pedidas (até 300). */
  priceSummary?(keys: string[]): Promise<ReadResult<PriceSummaryRow[]>>;
  /** Parte 3: até 8 nomes já comprados que começam com o texto. */
  itemSuggestions?(prefix: string): Promise<ReadResult<ItemSuggestion[]>>;
  /** Grupos automáticos (0019): a memória item → grupo da conta, mais usados primeiro. */
  itemCategories?(): Promise<ReadResult<CategoryRow[]>>;
  /**
   * Parte 4: share.create / share.cancel, SOZINHAS e fora da fila (só com internet). O código do
   * link vem só na resposta do share.create e não é guardado em lugar nenhum.
   */
  shareOp?(op: ShareOwnerOp): Promise<ShareOpResult>;
  /** Parte 4: share_status(list_id) — o link mais recente da lista (null = nenhum). */
  shareStatus?(listId: string): Promise<ReadResult<ShareStatus | null>>;
}

export type ShareOpResult = { kind: 'ok'; shareCode: string | null } | Exclude<SendResult, { kind: 'ok' }>;

/* ---------- conversão das linhas (snake_case → camelCase) ---------- */

type Row = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : Number.NaN);
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

export function mapList(r: Row): ShoppingList {
  return {
    id: str(r.id),
    name: str(r.name),
    limitCents: intOrNull(r.limit_cents),
    marketId: strOrNull(r.market_id),
    position: num(r.position) || 0,
    deletedAt: strOrNull(r.deleted_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function mapMarket(r: Row): Market {
  return {
    id: str(r.id),
    name: str(r.name),
    note: strOrNull(r.note),
    position: num(r.position) || 0,
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function mapSection(r: Row): ListSection {
  return {
    id: str(r.id),
    listId: str(r.list_id),
    name: str(r.name),
    position: num(r.position) || 0,
    deletedAt: strOrNull(r.deleted_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
  };
}

export function mapItem(r: Row): ListItem {
  return {
    id: str(r.id),
    listId: str(r.list_id),
    sectionId: strOrNull(r.section_id),
    name: str(r.name),
    quantity: num(r.quantity), // numeric pode chegar como texto
    unit: isUnit(r.unit) ? r.unit : 'un',
    priceCents: intOrNull(r.price_cents),
    checked: r.checked === true,
    unavailable: r.unavailable === true,
    position: num(r.position) || 0,
    deletedAt: strOrNull(r.deleted_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
    shopperMarked: r.shopper_marked === true,
    shopperNickname: strOrNull(r.shopper_nickname),
  };
}

function mapPurchaseItem(r: Row): PurchaseItem {
  return {
    name: str(r.name),
    section: strOrNull(r.section),
    quantity: num(r.quantity),
    unit: isUnit(r.unit) ? r.unit : 'un',
    price_cents: intOrNull(r.price_cents),
    line_cents: num(r.line_cents) || 0,
    unavailable: r.unavailable === true,
  };
}

export function mapPurchase(r: Row): Purchase {
  return {
    id: str(r.id),
    listName: str(r.list_name),
    finishedAt: str(r.finished_at),
    totalCents: num(r.total_cents) || 0,
    limitCents: intOrNull(r.limit_cents),
    marketId: strOrNull(r.market_id),
    marketName: strOrNull(r.market_name),
    items: Array.isArray(r.items) ? (r.items as Row[]).map(mapPurchaseItem) : [],
  };
}

const isObject = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const unitOf = (v: unknown): Unit | null => (isUnit(v) ? v : null);
/** bigint do banco chega como número no JSON; até 2^53 é exato (preço-base em centavos). */
const safeInt = (v: unknown): number | null => {
  const n = num(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** Linha de price_summary (snake_case) → camelCase; linha estranha é ignorada (null). */
export function mapPriceRow(r: unknown): PriceSummaryRow | null {
  if (!isObject(r) || !isObject(r.last)) return null;
  const nameKey = typeof r.name_key === 'string' ? r.name_key : null;
  const base = unitOf(r.base_unit);
  const last = r.last;
  const lastPrice = safeInt(last.unit_price_cents);
  const lastUnit = unitOf(last.unit);
  if (!nameKey || !base || lastPrice === null || !lastUnit || typeof last.bought_at !== 'string') return null;
  const markets = (Array.isArray(r.markets) ? r.markets : []).flatMap((m) => {
    if (!isObject(m) || typeof m.market_id !== 'string' || typeof m.bought_at !== 'string') return [];
    const price = safeInt(m.unit_price_cents);
    return price === null ? [] : [{ marketId: m.market_id, marketName: strOrNull(m.market_name), unitPriceCents: price, boughtAt: m.bought_at }];
  });
  return {
    nameKey,
    baseUnit: base,
    last: { unitPriceCents: lastPrice, marketId: strOrNull(last.market_id), marketName: strOrNull(last.market_name), boughtAt: last.bought_at, unit: lastUnit },
    markets,
  };
}

export function mapSuggestion(r: unknown): ItemSuggestion | null {
  if (!isObject(r) || typeof r.name !== 'string' || !r.name) return null;
  const unit = unitOf(r.unit);
  return unit ? { name: r.name, unit, times: num(r.times) || 0, lastBoughtAt: str(r.last_bought_at) } : null;
}

/** Linha de item_categories() (camelCase); linha estranha é ignorada. */
export function mapCategoryRow(r: unknown): CategoryRow | null {
  if (!isObject(r) || typeof r.itemKey !== 'string' || !r.itemKey || typeof r.group !== 'string' || !r.group) return null;
  return { itemKey: r.itemKey, group: r.group, subgroup: strOrNull(r.subgroup), hits: num(r.hits) || 0, updatedAt: str(r.updatedAt) };
}

/** Leitura por RPC: rede → network; qualquer erro (400/22023, 5xx, formato) → unavailable. */
function readRows<T>(data: unknown, error: unknown, status: number, map: (r: unknown) => T | null): ReadResult<T[]> {
  if (status === 0 || navigator.onLine === false) return { kind: 'network' };
  if (error || !Array.isArray(data)) return { kind: 'unavailable' };
  return { kind: 'ok', data: data.map(map).filter((x): x is T => x !== null) };
}

const LINK_STATUS = new Set(['active', 'cancelled', 'expired']);

/** share_status → ShareStatus; formato estranho → null (a tela mostra "sem link"). */
export function mapShareStatus(r: unknown): ShareStatus | null {
  if (!isObject(r) || typeof r.id !== 'string' || !LINK_STATUS.has(String(r.status)) || typeof r.expiresAt !== 'string') return null;
  const devices = (Array.isArray(r.devices) ? r.devices : []).flatMap((d) =>
    isObject(d) && typeof d.createdAt === 'string'
      ? [{ nickname: strOrNull(d.nickname), createdAt: d.createdAt, lastSeenAt: typeof d.lastSeenAt === 'string' ? d.lastSeenAt : d.createdAt }]
      : [],
  );
  return {
    id: r.id,
    status: r.status as ShareStatus['status'],
    expiresAt: r.expiresAt,
    createdAt: str(r.createdAt),
    cancelledAt: strOrNull(r.cancelledAt),
    expiredAt: strOrNull(r.expiredAt),
    sessions: Number.isSafeInteger(num(r.sessions)) ? num(r.sessions) : devices.length,
    devices,
  };
}

/** Resposta de share.create/share.cancel: o envelope da RPC + o código (só no create). */
export function interpretShareRpc(data: unknown, error: { message?: string; code?: string } | null, status: number): ShareOpResult {
  const result = interpretRpc(data, error, status);
  if (result.kind !== 'ok') return result;
  const code = (data as { shareCode?: unknown }).shareCode;
  return { kind: 'ok', shareCode: typeof code === 'string' && /^[A-Za-z0-9_-]{43}$/.test(code) ? code : null };
}

/**
 * Interpreta a resposta da RPC (QA-17). Só descarta o que o servidor apontou como inválido;
 * todo o resto mantém a fila para tentar de novo.
 */
export function interpretRpc(data: unknown, error: { message?: string; code?: string } | null, status: number): SendResult {
  if (status === 0 || (typeof navigator !== 'undefined' && navigator.onLine === false)) return { kind: 'network' };
  if (status === 401) return { kind: 'auth' };
  if (status === 400 || status === 413 || status === 422) return { kind: 'bad_request', status };
  if (!error && status >= 200 && status < 300 && data && typeof data === 'object') {
    const body = data as ApplyOpsResponse;
    if (body.ok === true) return { kind: 'ok' };
    if (body.ok === false && body.error && typeof body.error.code === 'string') {
      const message = typeof body.error.message === 'string' ? body.error.message : '';
      const opIndex = body.error.opIndex as unknown;
      if (DROP_CODES.has(body.error.code) && typeof opIndex === 'number' && Number.isInteger(opIndex) && opIndex >= 0) {
        return { kind: 'rejected', code: body.error.code, message, opIndex };
      }
      return { kind: 'retry', code: body.error.code, message };
    }
  }
  if (import.meta.env.DEV) console.warn('apply_list_ops: resposta fora do envelope', status, error?.message);
  return { kind: 'retry', code: `http_${status}`, message: 'O servidor não respondeu como esperado.' };
}

const COLUMNS = {
  shopping_lists: 'id, name, limit_cents, market_id, position, deleted_at, created_at, updated_at',
  list_sections: 'id, list_id, name, position, deleted_at, created_at, updated_at',
  list_items: 'id, list_id, section_id, name, quantity, unit, price_cents, checked, unavailable, position, deleted_at, created_at, updated_at, shopper_marked, shopper_nickname',
  purchases: 'id, list_name, finished_at, total_cents, limit_cents, market_id, market_name, items',
  markets: 'id, name, note, position, created_at, updated_at',
} as const;

/**
 * O PostgREST corta cada select em `max_rows` (config.toml: 500; painel: 1000). O front pede
 * páginas de PAGE_SIZE, mas NÃO usa esse tamanho como sinal de fim (QA-16): avança pelo que
 * veio e só para numa página vazia.
 */
export const PAGE_SIZE = 1000;

type PageResult = { data: unknown[] | null; error: unknown; status: number };

async function selectAll(table: keyof typeof COLUMNS): Promise<{ rows: Row[] } | { network: true } | { failed: true }> {
  const rows: Row[] = [];
  for (let from = 0; ; ) {
    const page = (await getSupabase()
      .from(table)
      .select(COLUMNS[table] as string) // string: o parser de tipos do select não aguenta a união das 5 tabelas
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1)) as PageResult;
    if (page.status === 0 || navigator.onLine === false) return { network: true };
    if (page.error || !Array.isArray(page.data)) return { failed: true };
    if (page.data.length === 0) return { rows };
    rows.push(...(page.data as Row[]));
    from += page.data.length;
  }
}

export const supabaseListsBackend: ListsBackend = {
  async fetchAll() {
    try {
      const results = await Promise.all([
        selectAll('shopping_lists'),
        selectAll('list_sections'),
        selectAll('list_items'),
        selectAll('purchases'),
        selectAll('markets'),
      ]);
      if (results.some((r) => 'network' in r)) return { kind: 'network' };
      const [lists, sections, items, purchases, markets] = results.map((r) => ('rows' in r ? r.rows : null));
      if (!lists || !sections || !items || !purchases || !markets) return { kind: 'error', message: 'Não foi possível carregar suas listas.' };
      return {
        kind: 'ok',
        snapshot: {
          lists: lists.map(mapList),
          sections: sections.map(mapSection),
          items: items.map(mapItem),
          purchases: purchases.map(mapPurchase),
          markets: markets.map(mapMarket),
        },
      };
    } catch {
      return { kind: 'network' };
    }
  },
  async send(ops) {
    try {
      const { data, error, status } = await getSupabase().rpc('apply_list_ops', { ops });
      return interpretRpc(data, error, status);
    } catch {
      return { kind: 'network' };
    }
  },
  async priceSummary(keys) {
    try {
      const { data, error, status } = await getSupabase().rpc('price_summary', { keys });
      return readRows(data, error, status, mapPriceRow);
    } catch {
      return { kind: 'network' };
    }
  },
  async itemSuggestions(prefix) {
    try {
      const { data, error, status } = await getSupabase().rpc('item_suggestions', { prefix });
      return readRows(data, error, status, mapSuggestion);
    } catch {
      return { kind: 'network' };
    }
  },
  async itemCategories() {
    try {
      const { data, error, status } = await getSupabase().rpc('item_categories');
      return readRows(data, error, status, mapCategoryRow);
    } catch {
      return { kind: 'network' };
    }
  },
  async shareOp(op) {
    try {
      const { data, error, status } = await getSupabase().rpc('apply_list_ops', { ops: [op] });
      return interpretShareRpc(data, error, status);
    } catch {
      return { kind: 'network' };
    }
  },
  async shareStatus(listId) {
    try {
      const { data, error, status } = await getSupabase().rpc('share_status', { list_id: listId });
      if (status === 0 || navigator.onLine === false) return { kind: 'network' };
      if (error) return { kind: 'unavailable' };
      return { kind: 'ok', data: data === null ? null : mapShareStatus(data) };
    } catch {
      return { kind: 'network' };
    }
  },
  async refreshAuth() {
    try {
      const { data, error } = await getSupabase().auth.refreshSession();
      if (!error && data.session) return 'ok';
      // 4xx do GoTrue (refresh token inválido/revogado, sem sessão) = acabou; rede/5xx = tentar depois.
      const status = (error as { status?: number } | null)?.status ?? 0;
      if (!error || (status >= 400 && status < 500) || error.name === 'AuthSessionMissingError') return 'ended';
      return 'retry';
    } catch {
      return 'retry';
    }
  },
};

/** Modo simulado: sem internet (navigator.onLine) = falha de rede, para o E2E offline valer. */
export const mockListsBackend: ListsBackend = {
  async fetchAll() {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockListsFetch } = await import('../api-mock');
    const result = mockListsFetch();
    return result.ok ? { kind: 'ok', snapshot: result.data } : { kind: 'error', message: result.error.message };
  },
  async send(ops) {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockApplyListOps } = await import('../api-mock');
    return interpretRpc(mockApplyListOps(ops), null, 200);
  },
  async priceSummary(keys) {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockPriceSummary } = await import('../api-mock');
    const result = mockPriceSummary(keys);
    return result.ok ? { kind: 'ok', data: result.data } : { kind: 'unavailable' };
  },
  async itemSuggestions(prefix) {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockItemSuggestions } = await import('../api-mock');
    const result = mockItemSuggestions(prefix);
    return result.ok ? { kind: 'ok', data: result.data } : { kind: 'unavailable' };
  },
  async itemCategories() {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockItemCategories } = await import('../api-mock');
    const result = mockItemCategories();
    return result.ok ? { kind: 'ok', data: result.data } : { kind: 'unavailable' };
  },
  async shareOp(op) {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockApplyListOps } = await import('../api-mock');
    return interpretShareRpc(mockApplyListOps([op]), null, 200);
  },
  async shareStatus(listId) {
    if (navigator.onLine === false) return { kind: 'network' };
    const { mockShareStatus } = await import('../api-mock');
    const result = mockShareStatus(listId);
    return result.ok ? { kind: 'ok', data: result.data } : { kind: 'unavailable' };
  },
};

export function defaultListsBackend(): ListsBackend {
  return isMockEnabled() ? mockListsBackend : supabaseListsBackend;
}
