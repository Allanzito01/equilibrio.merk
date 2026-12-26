import type { ListItem, ListSection, ListsSnapshot, Market, ShoppingList } from '../api-types';
import { cartTotal, estimateTotal } from './money';
import { isLiveItem } from './ops';

const byPosition = <T extends { position: number; createdAt: string }>(a: T, b: T) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt);

/** Listas fora da lixeira, na ordem. */
export function liveLists(s: ListsSnapshot): ShoppingList[] {
  return s.lists.filter((l) => !l.deletedAt).sort(byPosition);
}

/** Mercados da pessoa, na ordem (Parte 3). */
export function sortedMarkets(s: ListsSnapshot): Market[] {
  return [...(s.markets ?? [])].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name, 'pt-BR'));
}

/** Mercado pelo id (null se não existe mais). */
export function marketById(s: ListsSnapshot, id: string | null | undefined): Market | null {
  return id ? ((s.markets ?? []).find((m) => m.id === id) ?? null) : null;
}

/**
 * Ordem na tela, dentro de cada sublista: a pegar, depois pegos, depois "Não tem no mercado".
 * A ordem original fica dentro de cada bloco.
 */
export function shoppingOrder<T extends Pick<ListItem, 'checked' | 'unavailable'>>(items: readonly T[]): T[] {
  const rank = (i: T) => (i.unavailable ? 2 : i.checked ? 1 : 0);
  return [0, 1, 2].flatMap((r) => items.filter((i) => rank(i) === r));
}

export interface ListSummary {
  itemCount: number;
  checkedCount: number;
  /** 0020: "Não tem no mercado" (contam em itemCount, mas não na estimativa). */
  unavailableCount: number;
  cartCents: number;
  estimateCents: number;
}

export function summarize(items: ListItem[]): ListSummary {
  return {
    itemCount: items.length,
    checkedCount: items.filter((i) => i.checked).length,
    unavailableCount: items.filter((i) => i.unavailable).length,
    cartCents: cartTotal(items),
    estimateCents: estimateTotal(items),
  };
}

export interface ListContent {
  list: ShoppingList;
  sections: { section: ListSection; items: ListItem[] }[];
  /** Itens sem sublista. */
  loose: ListItem[];
  /** Todos os itens visíveis da lista (para totais). */
  items: ListItem[];
}

/** Conteúdo visível de uma lista (null se não existe ou está na lixeira). */
export function listContent(s: ListsSnapshot, listId: string): ListContent | null {
  const list = s.lists.find((l) => l.id === listId && !l.deletedAt);
  if (!list) return null;
  const items = s.items.filter((i) => i.listId === listId && isLiveItem(s, i)).sort(byPosition);
  const sections = s.sections
    .filter((x) => x.listId === listId && !x.deletedAt)
    .sort(byPosition)
    .map((section) => ({ section, items: items.filter((i) => i.sectionId === section.id) }));
  return { list, sections, loose: items.filter((i) => !i.sectionId), items };
}

export function listItems(s: ListsSnapshot, listId: string): ListItem[] {
  return s.items.filter((i) => i.listId === listId && isLiveItem(s, i));
}

export type TrashEntry =
  | { kind: 'list'; id: string; name: string; deletedAt: string; detail: string }
  | { kind: 'section'; id: string; name: string; deletedAt: string; detail: string }
  | { kind: 'item'; id: string; name: string; deletedAt: string; detail: string };

/**
 * O que está na lixeira. Conteúdo de lista apagada vai junto com a lista; itens que foram
 * para a lixeira junto com a sublista aparecem dentro dela (voltam ao restaurar a sublista).
 */
export function trashEntries(s: ListsSnapshot): TrashEntry[] {
  const listName = (id: string) => s.lists.find((l) => l.id === id)?.name ?? '';
  const liveList = (id: string) => s.lists.some((l) => l.id === id && !l.deletedAt);
  const entries: TrashEntry[] = [];
  for (const l of s.lists) {
    if (!l.deletedAt) continue;
    const count = s.items.filter((i) => i.listId === l.id && !i.deletedAt).length;
    entries.push({ kind: 'list', id: l.id, name: l.name, deletedAt: l.deletedAt, detail: count === 1 ? 'Lista com 1 item' : `Lista com ${count} itens` });
  }
  for (const x of s.sections) {
    if (!x.deletedAt || !liveList(x.listId)) continue;
    const count = s.items.filter((i) => i.sectionId === x.id && i.deletedAt === x.deletedAt).length;
    entries.push({
      kind: 'section', id: x.id, name: x.name, deletedAt: x.deletedAt,
      detail: `Sublista de "${listName(x.listId)}" · ${count === 1 ? '1 item' : `${count} itens`}`,
    });
  }
  for (const i of s.items) {
    if (!i.deletedAt || !liveList(i.listId)) continue;
    const section = i.sectionId ? s.sections.find((x) => x.id === i.sectionId) : undefined;
    if (section?.deletedAt === i.deletedAt) continue; // foi junto com a sublista
    entries.push({ kind: 'item', id: i.id, name: i.name, deletedAt: i.deletedAt, detail: `Item de "${listName(i.listId)}"` });
  }
  return entries.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
}
