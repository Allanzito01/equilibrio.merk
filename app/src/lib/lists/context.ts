import { createContext, useContext, useSyncExternalStore } from 'react';
import type { ListsBackend } from './backend';
import type { ListsState, ListsStore } from './store';

export const ListsContext = createContext<ListsStore | null>(null);

/** Permite aos testes trocar o servidor das listas (o app usa o padrão: Supabase ou simulado). */
export const ListsBackendContext = createContext<ListsBackend | null>(null);

export function useListsStore(): ListsStore {
  const store = useContext(ListsContext);
  if (!store) throw new Error('useListsStore precisa estar dentro de <ListsProvider>.');
  return store;
}

const NO_STATE: ListsState = { view: null, pending: 0, online: true, loadError: null, notices: [], stuck: false, prices: {}, shares: {}, categories: {} };
const noop = () => () => {};

/** Estado das listas; fora do provider (ex.: deslogado) devolve um estado vazio. */
export function useListsState(): ListsState {
  const store = useContext(ListsContext);
  return useSyncExternalStore(store ? store.subscribe : noop, store ? store.getState : () => NO_STATE);
}
