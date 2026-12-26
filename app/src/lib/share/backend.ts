import type { ListsSnapshot, ShareReadOutput } from '../api-types';
import { friendlyError } from '../errors';
import { interpretRpc, type ListsBackend, type SendResult } from '../lists/backend';
import { isUnit } from '../lists/money';
import { emptySnapshot } from '../lists/ops';
import { callShare, type ShareCall } from './client';

/*
 * "Servidor" das listas para quem recebe o link: a mesma ListsStore (fila, reenvio, QA-17/26/28)
 * falando com a função `share` (read/ops) pelo sessionToken. `share_expired` = a sessão morreu
 * (cancelado, expirado, finalizado): avisa a tela, que apaga a fila com aviso (D9).
 */

export interface ShopperMeta {
  marketName: string | null;
  expiresAt: string;
}

export interface ShopperHooks {
  onExpired(): void;
  onMeta(meta: ShopperMeta): void;
}

type Row = Record<string, unknown>;
const isObject = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const intOrNull = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);

/** Resposta do `read` → retrato com UMA lista (o que a tela da lista já sabe mostrar). */
export function snapshotFromRead(data: unknown): { snapshot: ListsSnapshot; meta: ShopperMeta } | null {
  if (!isObject(data) || !isObject(data.list) || typeof data.list.id !== 'string' || typeof data.expiresAt !== 'string') return null;
  const read = data as unknown as ShareReadOutput;
  const listId = read.list.id;
  const at = '';
  const snapshot = emptySnapshot();
  snapshot.lists = [{ id: listId, name: str(read.list.name), limitCents: intOrNull(read.list.limitCents), marketId: null, position: 0, deletedAt: null, createdAt: at, updatedAt: at }];
  snapshot.sections = (Array.isArray(read.sections) ? read.sections : []).flatMap((x) =>
    isObject(x) && typeof x.id === 'string'
      ? [{ id: x.id, listId, name: str(x.name), position: typeof x.position === 'number' ? x.position : 0, deletedAt: null, createdAt: at, updatedAt: at }]
      : [],
  );
  snapshot.items = (Array.isArray(read.items) ? read.items : []).flatMap((x) => {
    if (!isObject(x) || typeof x.id !== 'string') return [];
    const quantity = typeof x.quantity === 'number' ? x.quantity : Number(x.quantity);
    return [
      {
        id: x.id,
        listId,
        sectionId: typeof x.sectionId === 'string' ? x.sectionId : null,
        name: str(x.name),
        quantity,
        unit: isUnit(x.unit) ? x.unit : 'un',
        priceCents: intOrNull(x.priceCents),
        checked: x.checked === true,
        unavailable: x.unavailable === true,
        position: typeof x.position === 'number' ? x.position : 0,
        deletedAt: null,
        createdAt: str(x.updatedAt),
        updatedAt: str(x.updatedAt),
      },
    ];
  });
  return { snapshot, meta: { marketName: typeof read.list.marketName === 'string' ? read.list.marketName : null, expiresAt: read.expiresAt } };
}

/** Resposta do `ops` → o mesmo SendResult da apply_list_ops (a fila decide igual). */
export function sendResultFromShare(result: ShareCall<unknown>): SendResult | 'expired' {
  if (result.kind === 'ok') return { kind: 'ok' };
  if (result.kind === 'network') return { kind: 'network' };
  if (result.kind === 'bad') {
    if (result.status === 0) return { kind: 'network' };
    if (result.status === 400 || result.status === 413 || result.status === 422) return { kind: 'bad_request', status: result.status };
    return { kind: 'retry', code: `http_${result.status}`, message: 'O servidor não respondeu como esperado.' };
  }
  if (result.code === 'share_expired') return 'expired';
  // "id de item já usado em outra lista" (forbidden + opIndex): só aquela op sai, com aviso.
  if (result.code === 'forbidden' && result.opIndex !== null) {
    return { kind: 'rejected', code: result.code, message: result.message, opIndex: result.opIndex };
  }
  return interpretRpc({ ok: false, error: { code: result.code, message: result.message, opIndex: result.opIndex } }, null, 200);
}

export function createShopperBackend(token: string, hooks: ShopperHooks): ListsBackend {
  return {
    async fetchAll() {
      const result = await callShare<ShareReadOutput>({ action: 'read', sessionToken: token });
      if (result.kind === 'network') return { kind: 'network' };
      if (result.kind === 'error' && result.code === 'share_expired') {
        hooks.onExpired();
        return { kind: 'error', message: friendlyError({ code: 'share_expired', message: '' }) };
      }
      if (result.kind === 'ok') {
        const mapped = snapshotFromRead(result.data);
        if (mapped) {
          hooks.onMeta(mapped.meta);
          return { kind: 'ok', snapshot: mapped.snapshot };
        }
      }
      if (result.kind === 'error' && result.code === 'rate_limited') return { kind: 'error', message: friendlyError({ code: 'rate_limited', message: result.message }) };
      return { kind: 'error', message: 'Não foi possível carregar a lista. Tente de novo em instantes.' };
    },
    async send(ops) {
      const result = sendResultFromShare(await callShare({ action: 'ops', sessionToken: token, ops }));
      if (result === 'expired') {
        hooks.onExpired();
        return { kind: 'auth' }; // a loja chama refreshAuth → 'ended' → a tela encerra a sessão
      }
      return result;
    },
    async refreshAuth() {
      return 'ended'; // a sessão do link não se renova: morreu, acabou
    },
  };
}

/** `leave`: apaga a sessão no servidor (libera a vaga). Falha de rede não impede sair. */
export async function leaveShare(token: string): Promise<void> {
  await callShare({ action: 'leave', sessionToken: token });
}
