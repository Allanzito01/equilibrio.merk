/**
 * Grupos automáticos: qual sublista um item novo recebe, e o que a conta "aprende".
 * Prioridade: memória da conta (item_categories, com cache) > dicionário embutido. Em cada nível
 * do nome (do mais específico para o mais curto) olha primeiro a memória, depois o dicionário.
 */
import type { ListItem, ListOp, ListSection, ListsSnapshot } from '../api-types';
import { itemKey } from '../lists/prices';
import { DICTIONARY, levels } from './dictionary';

/** Memória da conta: chave do item → nome do grupo (sublista). */
export type CategoryMemory = Readonly<Record<string, string>>;

/** Linha de item_categories() (docs/api.md). */
export interface CategoryRow {
  itemKey: string;
  group: string;
  subgroup: string | null;
  hits: number;
  updatedAt: string;
}

export const GROUP_NAME_MAX = 40;

/**
 * Espelha app_private.category_name (0019): tira marcas de direção, junta espaços (inclusive os
 * Unicode), apara e corta em 40 caracteres. null = vazio.
 */
export function categoryName(name: string): string | null {
  const s = name
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g, ' ')
    .replace(/^ +| +$/g, '');
  const cut = Array.from(s).slice(0, GROUP_NAME_MAX).join('').replace(/^ +| +$/g, '');
  return cut === '' ? null : cut;
}

export type GroupSource = 'memory' | 'dictionary';

/** Grupo para um nome de item (null = nenhum). */
export function resolveGroup(name: string, memory: CategoryMemory): { group: string; source: GroupSource } | null {
  const key = itemKey(name);
  if (!key) return null;
  // Em cada nível: primeiro a memória (nome e singular), depois o dicionário.
  for (const forms of levels(key)) {
    for (const c of forms) {
      const remembered = Object.prototype.hasOwnProperty.call(memory, c) ? memory[c] : undefined;
      if (remembered) return { group: remembered, source: 'memory' };
    }
    for (const c of forms) {
      const known = DICTIONARY.get(c);
      if (known) return { group: known.group, source: 'dictionary' };
    }
  }
  return null;
}

/** Mesma sublista = mesmo nome sem diferença de maiúsculas/acentos ("limpeza" = "Limpeza"). */
const sameGroup = (a: string, b: string) => itemKey(a) !== null && itemKey(a) === itemKey(b);

export interface Placement {
  itemId: string;
  name: string;
  group: string;
  sectionId: string;
  /** A sublista foi criada agora para este item (ou para outro do mesmo lote). */
  created: boolean;
}

/**
 * Põe cada `item.create` SEM sublista da lista na sublista do seu grupo. Se a lista não tem uma
 * sublista com esse nome, acrescenta o `section.create` antes (uma por grupo no lote).
 */
export function autoGroup(
  ops: readonly ListOp[],
  view: ListsSnapshot,
  listId: string,
  memory: CategoryMemory,
  newId: () => string,
): { ops: ListOp[]; placed: Placement[] } {
  const live = view.sections.filter((s) => s.listId === listId && !s.deletedAt);
  const fresh: ListSection[] = [];
  const out: ListOp[] = [];
  const placed: Placement[] = [];
  for (const op of ops) {
    if (op.op !== 'item.create' || op.listId !== listId || op.sectionId) {
      out.push(op);
      continue;
    }
    const hit = resolveGroup(op.name, memory);
    const group = hit ? categoryName(hit.group) : null;
    if (!group) {
      out.push(op);
      continue;
    }
    let section = live.find((s) => sameGroup(s.name, group));
    let created = false;
    if (!section) {
      section = fresh.find((s) => sameGroup(s.name, group));
      created = true;
      if (!section) {
        section = { id: newId(), listId, name: group, position: 0, deletedAt: null, createdAt: '', updatedAt: '' };
        fresh.push(section);
        out.push({ op: 'section.create', id: section.id, listId, name: group });
      }
    }
    out.push({ ...op, sectionId: section.id });
    placed.push({ itemId: op.id, name: op.name, group: section.name, sectionId: section.id, created });
  }
  return { ops: out, placed };
}

/**
 * O que o banco aprende com um lote (trigger list_items_learn_category): item criado numa sublista
 * ou que MUDOU de sublista, vivo, com chave. Grupo = nome da sublista (limpo, até 40).
 */
export function learnFromOps(before: ListsSnapshot, after: ListsSnapshot, ops: readonly ListOp[]): [string, string][] {
  const out: [string, string][] = [];
  const prev = new Map<string, ListItem>(before.items.map((i) => [i.id, i]));
  const seen = new Set<string>();
  for (const op of ops) {
    if (op.op !== 'item.create' && !(op.op === 'item.update' && 'sectionId' in op)) continue;
    if (seen.has(op.id)) continue;
    seen.add(op.id);
    const item = after.items.find((i) => i.id === op.id);
    if (!item || item.deletedAt || !item.sectionId) continue;
    const old = prev.get(op.id);
    if (op.op === 'item.create' && old) continue; // reenvio do mesmo create não ensina
    if (old && old.sectionId === item.sectionId) continue; // não mudou de sublista
    const section = after.sections.find((s) => s.id === item.sectionId && s.listId === item.listId);
    const group = section ? categoryName(section.name) : null;
    const key = itemKey(item.name);
    if (group && key) out.push([key, group]);
  }
  return out;
}
