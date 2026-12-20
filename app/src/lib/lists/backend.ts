import { isMockEnabled } from '../api';
import type { ApplyOpsResponse, ListItem, ListOp, ListSection, ListsSnapshot, Purchase, PurchaseItem, ShoppingList } from '../api-types';
import { isUnit } from './money';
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

export interface ListsBackend {
  fetchAll(): Promise<FetchResult>;
  send(ops: ListOp[]): Promise<SendResult>;
  /**
   * Renova a sessão depois de um 401: 'ok' = pode reenviar; 'ended' = o servidor recusou o
   * refresh (sessão acabou de vez); 'retry' = não deu para saber agora (ex.: sem rede).
   */
  refreshAuth?(): Promise<RefreshResult>;
}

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
    position: num(r.position) || 0,
    deletedAt: strOrNull(r.deleted_at),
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
    position: num(r.position) || 0,
    deletedAt: strOrNull(r.deleted_at),
    createdAt: str(r.created_at),
    updatedAt: str(r.updated_at),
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
  };
}

export function mapPurchase(r: Row): Purchase {
  return {
    id: str(r.id),
    listName: str(r.list_name),
    finishedAt: str(r.finished_at),
    totalCents: num(r.total_cents) || 0,
    limitCents: intOrNull(r.limit_cents),
    items: Array.isArray(r.items) ? (r.items as Row[]).map(mapPurchaseItem) : [],
  };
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
  shopping_lists: 'id, name, limit_cents, position, deleted_at, created_at, updated_at',
  list_sections: 'id, list_id, name, position, deleted_at, created_at, updated_at',
  list_items: 'id, list_id, section_id, name, quantity, unit, price_cents, checked, position, deleted_at, created_at, updated_at',
  purchases: 'id, list_name, finished_at, total_cents, limit_cents, items',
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
      .select(COLUMNS[table])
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
      ]);
      if (results.some((r) => 'network' in r)) return { kind: 'network' };
      const [lists, sections, items, purchases] = results.map((r) => ('rows' in r ? r.rows : null));
      if (!lists || !sections || !items || !purchases) return { kind: 'error', message: 'Não foi possível carregar suas listas.' };
      return {
        kind: 'ok',
        snapshot: {
          lists: lists.map(mapList),
          sections: sections.map(mapSection),
          items: items.map(mapItem),
          purchases: purchases.map(mapPurchase),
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
};

export function defaultListsBackend(): ListsBackend {
  return isMockEnabled() ? mockListsBackend : supabaseListsBackend;
}
