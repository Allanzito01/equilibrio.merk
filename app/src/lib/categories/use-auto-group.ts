import { useCallback } from 'react';
import type { ListOp } from '../api-types';
import { useListsState } from '../lists/context';
import { newId } from '../lists/store';
import { autoGroup, type Placement } from './group';
import { useAutoGroup } from './setting';

export type GroupOps = (ops: ListOp[]) => { ops: ListOp[]; placed: Placement[] };

const passthrough: GroupOps = (ops) => ({ ops, placed: [] });

/**
 * Agrupa os itens novos da lista (memória da conta > dicionário). Só para o dono e com
 * "Agrupar automaticamente" ligado; senão devolve as ops como vieram.
 */
export function useGroupOps(listId: string, owner: boolean): GroupOps {
  const enabled = useAutoGroup();
  const { view, categories } = useListsState();
  const group = useCallback<GroupOps>(
    (ops) => (view ? autoGroup(ops, view, listId, categories, newId) : passthrough(ops)),
    [view, listId, categories],
  );
  return owner && enabled ? group : passthrough;
}
