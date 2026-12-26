import type {
  ListItem,
  ListOp,
  ListOpErrorCode,
  ListSection,
  ListsSnapshot,
  Market,
  PricePoint,
  Purchase,
  PurchaseItem,
  ShoppingList,
  Unit,
} from '../api-types';
import { cartTotal, isUnit, LIMIT_MAX_CENTS, lineCents, PRICE_MAX_CENTS, quantityProblem } from './money';
import { basePriceCents, baseUnit, itemKey } from './prices';

/*
 * Regras da RPC apply_list_ops (docs/plano-parte-2.md), em TypeScript puro.
 * Usado em dois lugares:
 *  - modo simulado: é o "servidor" (api-mock aplica o lote inteiro ou nada);
 *  - tela: aplica a fila pendente sobre o último retrato do servidor (atualização otimista)
 *    e recusa na hora o que o servidor recusaria (ex.: teto de itens), mesmo sem internet.
 * O banco é a fonte da verdade; se as regras divergirem, o servidor vence no próximo envio.
 */

export const MAX_OPS = 200;
export const MAX_LISTS = 50;
/** QA-19: listas por conta somando as vivas e as da lixeira. */
export const MAX_LISTS_TOTAL = 100;
/** QA-19: itens por conta somando todas as listas e a lixeira. */
export const MAX_ITEMS_TOTAL = 5000;
/** QA-18: linhas que um lote pode alterar (o simulado confere; o banco também). */
export const MAX_ROWS_PER_BATCH = 3000;
export const MAX_SECTIONS_PER_LIST = 30;
export const MAX_ITEMS_PER_LIST = 300;
export const MAX_PURCHASES = 500;
export const LIST_NAME_MAX = 60;
export const ITEM_NAME_MAX = 80;
export const TRASH_DAYS = 30;
/** Parte 3 (D1): mercados por conta, nome e observação. */
export const MAX_MARKETS = 30;
export const MARKET_NAME_MAX = 40;
export const MARKET_NOTE_MAX = 80;

export class OpError extends Error {
  constructor(
    public code: ListOpErrorCode,
    message: string,
    public opIndex = 0,
  ) {
    super(message);
  }
}

export interface ApplyContext {
  /** Data/hora ISO usada em created/updated/deleted/finished. */
  now: string;
  /** Diz se o id já pertence a OUTRO dono (só o simulado sabe; a tela não usa). */
  ownedByOther?: (id: string) => boolean;
  /** Orçamento de linhas alteradas no lote (QA-18). Omitido = sem conferência. */
  rowBudget?: number;
  /**
   * Parte 4 (D6): ops que vêm do link compartilhado (só o simulado usa). Os itens que elas
   * criam/alteram ganham a marca do comprador. Sem isto (o dono), quem mexe no item tira a marca.
   */
  shopper?: { sessionId: string; nickname: string | null };
}

export const emptySnapshot = (): ListsSnapshot => ({ lists: [], sections: [], items: [], purchases: [], markets: [] });

/** Completa um retrato salvo antes da Parte 3 (sem `markets`). */
export function withDefaults(s: ListsSnapshot): ListsSnapshot {
  return Array.isArray(s.markets) ? s : { ...s, markets: [] };
}

const marketsOf = (s: ListsSnapshot): Market[] => s.markets ?? [];

/* ---------- validação ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(message: string): never {
  throw new OpError('invalid_input', message);
}

function uuid(value: unknown, what = 'id'): string {
  if (typeof value !== 'string' || !UUID.test(value)) bad(`Identificador inválido (${what}).`);
  return value.toLowerCase();
}

/** Mesma limpeza do banco: controle vira espaço, espaços repetidos viram um, pontas aparadas. */
export function cleanName(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ') // [[:cntrl:]] do banco (inclui o \u0000)
      // Surrogate solto (metade de emoji): o jsonb do Postgres recusa a requisição inteira (QA-26).
      .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, ' ')
      .replace(/[ \t\n\r]+/g, ' ') // só espaço/tab/quebra ASCII (o NBSP fica, como no banco)
      .replace(/^ +| +$/g, '')
  );
}

/**
 * QA-39: nome digitado por alguém (item, sublista, lista, mercado, apelido) dentro de uma frase vai
 * isolado (FSI … PDI), para que marcas de direção no nome não virem o resto da frase. No JSX, use `<bdi>`.
 */
export function isolate(name: string): string {
  return `\u2068${name}\u2069`;
}

/** Marcas de direção do texto (as mesmas que o banco tira do apelido, mais U+061C — QA-39). */
export const BIDI_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** As ops com `name` levam o nome já limpo (o mesmo que a validação usa — QA-26). */
export function withCleanNames(ops: readonly ListOp[]): ListOp[] {
  return ops.map((op) => (typeof (op as { name?: unknown }).name === 'string' ? ({ ...op, name: cleanName((op as { name: string }).name) } as ListOp) : op));
}

/** Tamanho em caracteres (code points), como o banco conta — um emoji vale 1. */
export const charLength = (value: string): number => [...value].length;

function text(value: unknown, max: number, what: string): string {
  if (typeof value !== 'string') bad(`Informe o nome ${what}.`);
  const clean = cleanName(value);
  if (charLength(clean) < 1) bad(`Informe o nome ${what}.`);
  if (charLength(clean) > max) bad(`O nome ${what} pode ter no máximo ${max} caracteres.`);
  return clean;
}

function intIn(value: unknown, min: number, max: number, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) bad(message);
  return value;
}

/** Mesma faixa do banco: int4 (QA-36). */
export const POSITION_MIN = -2_147_483_648;
export const POSITION_MAX = 2_147_483_647;

const optionalPosition = (v: unknown): number | undefined =>
  v === undefined ? undefined : intIn(v, POSITION_MIN, POSITION_MAX, 'Posição inválida.');

function limitValue(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return intIn(v, 0, LIMIT_MAX_CENTS, 'Limite de gasto inválido.');
}

function priceValue(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return intIn(v, 0, PRICE_MAX_CENTS, 'Preço inválido (máximo R$ 999.999,99).');
}

/** Observação do mercado: ausente/null/só espaços → null; mesma limpeza dos nomes. */
function noteValue(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const message = `A observação pode ter até ${MARKET_NOTE_MAX} caracteres.`;
  if (typeof v !== 'string') bad(message);
  const clean = cleanName(v);
  if (!clean) return null;
  if (charLength(clean) > MARKET_NOTE_MAX) bad(message);
  return clean;
}

const marketNotFound = (): never => {
  throw new OpError('not_found', 'Mercado não encontrado.');
};

/** marketId de lista/compra: null/ausente = sem mercado; senão precisa existir (e ser seu). */
function marketRef(s: ListsSnapshot, v: unknown): Market | null {
  if (v === null || v === undefined) return null;
  const id = uuid(v, 'mercado');
  return marketsOf(s).find((m) => m.id === id) ?? marketNotFound();
}

function unitValue(v: unknown): Unit {
  if (!isUnit(v)) bad('Unidade inválida.');
  return v;
}

function checkQuantity(quantity: unknown, unit: Unit): number {
  if (typeof quantity !== 'number') bad('Quantidade inválida.');
  const problem = quantityProblem(quantity, unit);
  if (problem) bad(problem);
  return quantity;
}

const notFound = (what: string): never => {
  throw new OpError('not_found', `${what} não foi encontrada (pode ter sido apagada de vez).`);
};

/* ---------- helpers ---------- */

/** Posição seguinte, com o teto do int4 (igual ao banco: least(max + 1, 2147483647)). */
const nextPosition = (rows: { position: number }[]) => Math.min(rows.reduce((max, r) => Math.max(max, r.position), -1) + 1, POSITION_MAX);

function liveList(s: ListsSnapshot, id: string): ShoppingList {
  const list = s.lists.find((l) => l.id === id);
  if (!list || list.deletedAt) return notFound('A lista');
  return list;
}

function findSection(s: ListsSnapshot, id: string): ListSection {
  const section = s.sections.find((x) => x.id === id);
  if (!section) return notFound('A sublista');
  liveList(s, section.listId); // lista na lixeira bloqueia os filhos
  return section;
}

function findItem(s: ListsSnapshot, id: string): ListItem {
  const item = s.items.find((x) => x.id === id);
  if (!item) return notFound('O item');
  liveList(s, item.listId);
  return item;
}

function sectionOfList(s: ListsSnapshot, sectionId: unknown, listId: string): string | null {
  if (sectionId === null || sectionId === undefined) return null;
  const id = uuid(sectionId, 'sublista');
  const section = s.sections.find((x) => x.id === id);
  if (!section) return notFound('A sublista');
  if (section.listId !== listId) throw new OpError('forbidden', 'A sublista é de outra lista.');
  if (section.deletedAt) return notFound('A sublista'); // na lixeira: igual ao banco (QA-22)
  return id;
}

/** Itens "visíveis": fora da lixeira e de sublista que não esteja na lixeira. */
export function isLiveItem(s: ListsSnapshot, item: ListItem): boolean {
  if (item.deletedAt) return false;
  if (!item.sectionId) return true;
  const section = s.sections.find((x) => x.id === item.sectionId);
  return !section?.deletedAt;
}

function hardDeleteList(s: ListsSnapshot, listId: string): ListsSnapshot {
  return {
    ...s,
    lists: s.lists.filter((l) => l.id !== listId),
    sections: s.sections.filter((x) => x.listId !== listId),
    items: s.items.filter((x) => x.listId !== listId),
  };
}

/* ---------- uma op ---------- */

/** Campos aceitos em cada op (campo desconhecido → invalid_input, como no banco). */
const FIELDS: Record<ListOp['op'], readonly string[]> = {
  'list.create': ['id', 'name', 'limitCents', 'position', 'marketId'],
  'list.update': ['id', 'name', 'limitCents', 'position', 'marketId'],
  'list.delete': ['id'],
  'list.restore': ['id'],
  'section.create': ['id', 'listId', 'name', 'position'],
  'section.update': ['id', 'name', 'position'],
  'section.delete': ['id'],
  'section.restore': ['id'],
  'item.create': ['id', 'listId', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'position'],
  'item.update': ['id', 'sectionId', 'name', 'quantity', 'unit', 'priceCents', 'checked', 'position'],
  'item.set_unavailable': ['id', 'value'],
  'item.delete': ['id'],
  'item.restore': ['id'],
  'list.finalize': ['id', 'purchaseId', 'reuse', 'marketId'],
  'market.create': ['id', 'name', 'note', 'position'],
  'market.update': ['id', 'name', 'note', 'position'],
  'market.delete': ['id'],
  'purchase.delete': ['id'],
  'trash.empty': [],
};

function checkFields(op: Record<string, unknown>): void {
  const allowed = Object.prototype.hasOwnProperty.call(FIELDS, String(op.op)) ? FIELDS[op.op as ListOp['op']] : null;
  if (!allowed) bad('Operação desconhecida.');
  const extra = Object.keys(op).find((k) => k !== 'op' && !allowed.includes(k));
  if (extra) bad(`Campo desconhecido: ${extra}.`);
}

function applyOne(s: ListsSnapshot, raw: ListOp, ctx: ApplyContext): ListsSnapshot {
  const op = raw as ListOp & Record<string, unknown>;
  checkFields(op);
  const now = ctx.now;
  const guardNew = (id: string) => {
    if (ctx.ownedByOther?.(id)) throw new OpError('forbidden', 'Esse identificador não é seu.');
  };

  switch (op.op) {
    case 'list.create': {
      const id = uuid(op.id);
      guardNew(id);
      if (s.lists.some((l) => l.id === id)) return s; // idempotente
      const name = text(op.name, LIST_NAME_MAX, 'da lista');
      const limitCents = limitValue(op.limitCents);
      const position = optionalPosition(op.position) ?? nextPosition(s.lists);
      const market = marketRef(s, op.marketId);
      if (s.lists.filter((l) => !l.deletedAt).length >= MAX_LISTS) {
        throw new OpError('limit_reached', `Você pode ter no máximo ${MAX_LISTS} listas. Apague uma para criar outra.`);
      }
      if (s.lists.length >= MAX_LISTS_TOTAL) {
        throw new OpError(
          'limit_reached',
          `Você chegou a ${MAX_LISTS_TOTAL} listas, contando a lixeira. Esvazie a lixeira para criar mais.`,
        );
      }
      const list: ShoppingList = { id, name, limitCents, marketId: market?.id ?? null, position, deletedAt: null, createdAt: now, updatedAt: now };
      return { ...s, lists: [...s.lists, list] };
    }
    case 'list.update': {
      const id = uuid(op.id);
      const list = s.lists.find((l) => l.id === id) ?? notFound('A lista');
      const patch: Partial<ShoppingList> = {};
      if (op.name !== undefined) patch.name = text(op.name, LIST_NAME_MAX, 'da lista');
      if (op.limitCents !== undefined) patch.limitCents = limitValue(op.limitCents);
      if (op.position !== undefined) patch.position = optionalPosition(op.position);
      if (op.marketId !== undefined) patch.marketId = marketRef(s, op.marketId)?.id ?? null;
      return { ...s, lists: s.lists.map((l) => (l === list ? { ...l, ...patch, updatedAt: now } : l)) };
    }
    case 'list.delete': {
      const id = uuid(op.id);
      const list = s.lists.find((l) => l.id === id);
      if (!list || list.deletedAt) return s;
      return { ...s, lists: s.lists.map((l) => (l === list ? { ...l, deletedAt: now, updatedAt: now } : l)) };
    }
    case 'list.restore': {
      const id = uuid(op.id);
      const list = s.lists.find((l) => l.id === id) ?? notFound('A lista');
      if (!list.deletedAt) return s;
      if (s.lists.filter((l) => !l.deletedAt).length >= MAX_LISTS) {
        throw new OpError('limit_reached', `Você já tem ${MAX_LISTS} listas. Apague uma antes de restaurar.`);
      }
      return { ...s, lists: s.lists.map((l) => (l === list ? { ...l, deletedAt: null, updatedAt: now } : l)) };
    }

    case 'section.create': {
      const id = uuid(op.id);
      guardNew(id);
      if (s.sections.some((x) => x.id === id)) return s;
      const listId = uuid(op.listId, 'lista');
      liveList(s, listId);
      const name = text(op.name, LIST_NAME_MAX, 'da sublista');
      const siblings = s.sections.filter((x) => x.listId === listId);
      if (siblings.length >= MAX_SECTIONS_PER_LIST) {
        throw new OpError('limit_reached', `Uma lista pode ter no máximo ${MAX_SECTIONS_PER_LIST} sublistas (contando a lixeira).`);
      }
      const position = optionalPosition(op.position) ?? nextPosition(siblings);
      const section: ListSection = { id, listId, name, position, deletedAt: null, createdAt: now, updatedAt: now };
      return { ...s, sections: [...s.sections, section] };
    }
    case 'section.update': {
      const section = findSection(s, uuid(op.id));
      const patch: Partial<ListSection> = {};
      if (op.name !== undefined) patch.name = text(op.name, LIST_NAME_MAX, 'da sublista');
      if (op.position !== undefined) patch.position = optionalPosition(op.position);
      return { ...s, sections: s.sections.map((x) => (x === section ? { ...x, ...patch, updatedAt: now } : x)) };
    }
    case 'section.delete': {
      const id = uuid(op.id);
      const section = s.sections.find((x) => x.id === id);
      if (!section || section.deletedAt) return s;
      liveList(s, section.listId);
      // A sublista e os itens dela (ainda não apagados) vão juntos, com o MESMO horário.
      return {
        ...s,
        sections: s.sections.map((x) => (x === section ? { ...x, deletedAt: now, updatedAt: now } : x)),
        items: s.items.map((i) => (i.sectionId === id && !i.deletedAt ? { ...i, deletedAt: now, updatedAt: now } : i)),
      };
    }
    case 'section.restore': {
      const section = findSection(s, uuid(op.id));
      if (!section.deletedAt) return s;
      const when = section.deletedAt;
      return {
        ...s,
        sections: s.sections.map((x) => (x === section ? { ...x, deletedAt: null, updatedAt: now } : x)),
        items: s.items.map((i) => (i.sectionId === section.id && i.deletedAt === when ? { ...i, deletedAt: null, updatedAt: now } : i)),
      };
    }

    case 'item.create': {
      const id = uuid(op.id);
      guardNew(id);
      if (s.items.some((x) => x.id === id)) return s;
      const listId = uuid(op.listId, 'lista');
      liveList(s, listId);
      const sectionId = sectionOfList(s, op.sectionId, listId);
      const name = text(op.name, ITEM_NAME_MAX, 'do item');
      const unit = unitValue(op.unit);
      const quantity = checkQuantity(op.quantity, unit);
      const priceCents = priceValue(op.priceCents);
      const siblings = s.items.filter((x) => x.listId === listId);
      if (siblings.length >= MAX_ITEMS_PER_LIST) {
        throw new OpError('limit_reached', `Uma lista pode ter no máximo ${MAX_ITEMS_PER_LIST} itens (contando a lixeira).`);
      }
      if (s.items.length >= MAX_ITEMS_TOTAL) {
        throw new OpError(
          'limit_reached',
          `Você chegou a ${MAX_ITEMS_TOTAL} itens, contando a lixeira. Esvazie a lixeira para adicionar mais.`,
        );
      }
      const position = optionalPosition(op.position) ?? nextPosition(siblings);
      const item: ListItem = {
        id, listId, sectionId, name, quantity, unit, priceCents, checked: false, position,
        deletedAt: null, createdAt: now, updatedAt: now,
      };
      return { ...s, items: [...s.items, item] };
    }
    case 'item.update': {
      const item = findItem(s, uuid(op.id));
      const next: ListItem = { ...item, updatedAt: now };
      if (op.sectionId !== undefined) next.sectionId = sectionOfList(s, op.sectionId, item.listId);
      if (op.name !== undefined) next.name = text(op.name, ITEM_NAME_MAX, 'do item');
      if (op.unit !== undefined) next.unit = unitValue(op.unit);
      if (op.quantity !== undefined || op.unit !== undefined) next.quantity = checkQuantity(op.quantity ?? item.quantity, next.unit);
      if (op.priceCents !== undefined) next.priceCents = priceValue(op.priceCents);
      if (op.checked !== undefined) {
        if (typeof op.checked !== 'boolean') bad('Valor de "marcado" inválido.');
        next.checked = op.checked;
        if (op.checked) next.unavailable = false; // 0020: marcar pego limpa o "em falta"
      }
      if (op.position !== undefined) next.position = optionalPosition(op.position) ?? item.position;
      return { ...s, items: s.items.map((x) => (x === item ? next : x)) };
    }
    case 'item.set_unavailable': {
      // 0020: "Não tem no mercado". Em falta e pego se excluem; repetir o valor não grava nada.
      const item = findItem(s, uuid(op.id));
      if (item.deletedAt) return notFound('O item');
      if (typeof op.value !== 'boolean') bad('Valor de "em falta" inválido.');
      if (Boolean(item.unavailable) === op.value) return s;
      const next: ListItem = { ...item, unavailable: op.value, updatedAt: now };
      if (op.value) next.checked = false;
      return { ...s, items: s.items.map((x) => (x === item ? next : x)) };
    }
    case 'item.delete': {
      const id = uuid(op.id);
      const item = s.items.find((x) => x.id === id);
      if (!item || item.deletedAt) return s;
      liveList(s, item.listId);
      return { ...s, items: s.items.map((x) => (x === item ? { ...x, deletedAt: now, updatedAt: now } : x)) };
    }
    case 'item.restore': {
      const item = findItem(s, uuid(op.id));
      if (!item.deletedAt) return s;
      const section = item.sectionId ? s.sections.find((x) => x.id === item.sectionId) : undefined;
      const sectionId = section && !section.deletedAt ? section.id : null;
      return { ...s, items: s.items.map((x) => (x === item ? { ...x, sectionId, deletedAt: null, updatedAt: now } : x)) };
    }

    case 'list.finalize': {
      const listId = uuid(op.id);
      const purchaseId = uuid(op.purchaseId, 'compra');
      if (typeof op.reuse !== 'boolean') bad('Escolha reaproveitar ou encerrar a lista.');
      if (s.purchases.some((p) => p.id === purchaseId)) return s; // já finalizada (reenvio)
      guardNew(purchaseId);
      const list = liveList(s, listId);
      // marketId ausente = o da lista; null = sem mercado; um id = esse (só na compra).
      const market = 'marketId' in op ? marketRef(s, op.marketId) : marketRef(s, list.marketId ?? null);
      const live = s.items.filter((i) => i.listId === listId && isLiveItem(s, i));
      // Retrato: itens sem sublista primeiro; depois na ordem das sublistas e dos itens.
      const sectionPos = (sid: string | null) => (sid ? (s.sections.find((x) => x.id === sid)?.position ?? 0) : -Infinity);
      // 0020: o retrato traz os pegos e os em falta (sem preço); total e preços pagos, só os pegos.
      const pictured = live
        .filter((i) => i.checked || i.unavailable)
        .sort((a, b) => sectionPos(a.sectionId) - sectionPos(b.sectionId) || a.position - b.position);
      const checked = pictured.filter((i) => i.checked);
      if (checked.length === 0) throw new OpError('nothing_checked', 'Marque pelo menos 1 item antes de finalizar a compra.');
      const sectionName = (id: string | null) => (id ? (s.sections.find((x) => x.id === id)?.name ?? null) : null);
      const items: PurchaseItem[] = pictured.map((i) =>
        i.checked
          ? {
              name: i.name,
              section: sectionName(i.sectionId),
              quantity: i.quantity,
              unit: i.unit,
              price_cents: i.priceCents,
              line_cents: i.priceCents === null ? 0 : lineCents(i.quantity, i.priceCents),
              unavailable: false,
            }
          : { name: i.name, section: sectionName(i.sectionId), quantity: i.quantity, unit: i.unit, price_cents: null, line_cents: 0, unavailable: true },
      );
      const purchase: Purchase = {
        id: purchaseId,
        listName: list.name,
        finishedAt: now,
        totalCents: cartTotal(checked),
        limitCents: list.limitCents,
        marketId: market?.id ?? null,
        marketName: market?.name ?? null,
        items,
      };
      // D3: um preço pago por item marcado COM preço (e com chave), no preço por unidade-base.
      const paid: PricePoint[] = checked
        .filter((i) => i.priceCents !== null && itemKey(i.name) !== null)
        .map((i, n) => ({
          id: `${purchaseId.slice(0, 24)}${(n + 1).toString(16).padStart(12, '0')}`,
          purchaseId,
          marketId: market?.id ?? null,
          marketName: market?.name ?? null,
          name: i.name,
          nameKey: itemKey(i.name) as string,
          unit: i.unit,
          baseUnit: baseUnit(i.unit),
          quantity: i.quantity,
          unitPriceCents: basePriceCents(i.unit, i.priceCents as number),
          boughtAt: now,
        }));
      let purchases = [...s.purchases, purchase];
      if (purchases.length > MAX_PURCHASES) {
        purchases = [...purchases].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).slice(purchases.length - MAX_PURCHASES);
      }
      const kept = new Set(purchases.map((p) => p.id));
      const pricePoints = [...(s.pricePoints ?? []), ...paid].filter((p) => kept.has(p.purchaseId)); // saem com a compra
      if (!op.reuse) return { ...hardDeleteList(s, listId), purchases, pricePoints };
      return {
        ...s,
        purchases,
        pricePoints,
        items: s.items.map((i) =>
          i.listId === listId && !i.deletedAt ? { ...i, checked: false, unavailable: false, priceCents: null, updatedAt: now } : i,
        ),
      };
    }
    case 'purchase.delete': {
      const id = uuid(op.id);
      if (!s.purchases.some((p) => p.id === id)) return s;
      return {
        ...s,
        purchases: s.purchases.filter((p) => p.id !== id),
        ...(s.pricePoints ? { pricePoints: s.pricePoints.filter((p) => p.purchaseId !== id) } : {}),
      };
    }

    case 'market.create': {
      const id = uuid(op.id);
      guardNew(id);
      const name = text(op.name, MARKET_NAME_MAX, 'do mercado');
      const note = noteValue(op.note);
      const position = optionalPosition(op.position) ?? nextPosition(marketsOf(s));
      if (marketsOf(s).some((m) => m.id === id)) return s; // idempotente
      if (marketsOf(s).length >= MAX_MARKETS) throw new OpError('limit_reached', `Você chegou ao limite de ${MAX_MARKETS} mercados.`);
      const market: Market = { id, name, note, position, createdAt: now, updatedAt: now };
      return { ...s, markets: [...marketsOf(s), market] };
    }
    case 'market.update': {
      const id = uuid(op.id);
      const patch: Partial<Market> = {};
      if (op.name !== undefined) patch.name = text(op.name, MARKET_NAME_MAX, 'do mercado');
      if ('note' in op) patch.note = noteValue(op.note);
      if (op.position !== undefined) patch.position = optionalPosition(op.position);
      const market = marketsOf(s).find((m) => m.id === id) ?? marketNotFound();
      return { ...s, markets: marketsOf(s).map((m) => (m === market ? { ...m, ...patch, updatedAt: now } : m)) };
    }
    case 'market.delete': {
      // Definitivo (sem lixeira): listas, compras e preços ficam sem o mercado (o nome do retrato fica).
      const id = uuid(op.id);
      if (!marketsOf(s).some((m) => m.id === id)) return s;
      const clear = <T extends { marketId?: string | null }>(rows: T[]): T[] =>
        rows.map((r) => (r.marketId === id ? { ...r, marketId: null } : r));
      return {
        ...s,
        markets: marketsOf(s).filter((m) => m.id !== id),
        lists: clear(s.lists),
        purchases: clear(s.purchases),
        ...(s.pricePoints ? { pricePoints: clear(s.pricePoints) } : {}),
      };
    }
    case 'trash.empty': {
      let next = s;
      for (const list of s.lists.filter((l) => l.deletedAt)) next = hardDeleteList(next, list.id);
      const goneSections = new Set(next.sections.filter((x) => x.deletedAt).map((x) => x.id));
      return {
        ...next,
        sections: next.sections.filter((x) => !x.deletedAt),
        items: next.items
          .filter((i) => !i.deletedAt)
          .map((i) => (i.sectionId && goneSections.has(i.sectionId) ? { ...i, sectionId: null } : i)),
      };
    }
    default:
      return bad('Operação desconhecida.');
  }
}

/**
 * D6: itens criados ou alterados nesta op levam a marca do comprador (op pelo link) ou perdem a
 * marca (op do dono). O retrato da compra não leva a marca (ele copia só os campos do item).
 */
function stampItems(before: ListsSnapshot, after: ListsSnapshot, shopper: ApplyContext['shopper']): ListsSnapshot {
  if (before.items === after.items) return after;
  const old = new Map(before.items.map((i) => [i.id, i]));
  let touched = false;
  const items = after.items.map((item) => {
    if (old.get(item.id) === item) return item;
    if (shopper) {
      touched = true;
      return { ...item, shopperMarked: true, shopperNickname: shopper.nickname, shopperSessionId: shopper.sessionId };
    }
    if (!item.shopperMarked && item.shopperNickname == null && item.shopperSessionId == null) return item;
    touched = true;
    return { ...item, shopperMarked: false, shopperNickname: null, shopperSessionId: null };
  });
  return touched ? { ...after, items } : after;
}

/**
 * Aplica as ops em ordem. Tudo ou nada: se uma falhar, lança OpError com o opIndex e o
 * retrato original não muda (as funções acima nunca alteram o objeto recebido).
 */
export function applyOps(snapshot: ListsSnapshot, ops: readonly ListOp[], ctx: ApplyContext): ListsSnapshot {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > MAX_OPS) {
    throw new OpError('invalid_input', `Envie de 1 a ${MAX_OPS} alterações por vez.`, 0);
  }
  let state = snapshot;
  let rows = 0;
  ops.forEach((op, index) => {
    try {
      if (typeof op !== 'object' || op === null) bad('Operação inválida.');
      const next = stampItems(state, applyOne(state, op, ctx), ctx.shopper);
      // trash.empty não conta no orçamento (igual ao banco); todas as outras contam o que alteram.
      if (ctx.rowBudget !== undefined && op.op !== 'trash.empty') {
        // market.delete conta 1: zerar o mercado de listas/compras/preços (a FK) fica fora (igual ao banco).
        rows += op.op === 'market.delete' ? (next === state ? 0 : 1) : rowsChanged(state, next);
        if (rows > ctx.rowBudget) throw new OpError('batch_too_large', 'Alterações demais de uma vez. Tente de novo em partes.');
      }
      state = next;
    } catch (error) {
      if (error instanceof OpError) throw new OpError(error.code, error.message, index);
      throw new OpError('invalid_input', 'Operação inválida.', index);
    }
  });
  return state;
}

/** Linhas criadas, alteradas ou apagadas entre dois retratos (as funções acima copiam só o que muda). */
export function rowsChanged(before: ListsSnapshot, after: ListsSnapshot): number {
  if (before === after) return 0;
  let count = 0;
  for (const key of ['lists', 'sections', 'items', 'purchases', 'markets', 'pricePoints'] as const) {
    const prev: readonly { id: string }[] = before[key] ?? [];
    const next: readonly { id: string }[] = after[key] ?? [];
    if (prev === next) continue;
    const old = new Map(prev.map((r) => [r.id, r]));
    for (const row of next) {
      if (old.get(row.id) !== row) count += 1; // nova ou alterada
      old.delete(row.id);
    }
    count += old.size; // apagadas
  }
  return count;
}

/** Aplica o que der (para a tela): uma op que falhe é pulada, sem derrubar as outras. */
export function applyOpsLenient(snapshot: ListsSnapshot, ops: readonly ListOp[], now: string): ListsSnapshot {
  return ops.reduce((state, op) => {
    try {
      return stampItems(state, applyOne(state, op, { now }), undefined);
    } catch {
      return state;
    }
  }, snapshot);
}

/** Dias que faltam para algo na lixeira ser apagado de vez (mínimo 0). */
export function daysLeftInTrash(deletedAt: string, now: number = Date.now()): number {
  const elapsed = now - new Date(deletedAt).getTime();
  return Math.max(0, Math.ceil(TRASH_DAYS - elapsed / 86_400_000));
}
