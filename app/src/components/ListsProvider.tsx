import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../lib/auth-context';
import { defaultListsBackend } from '../lib/lists/backend';
import { ListsBackendContext, ListsContext } from '../lib/lists/context';
import { ListsStore } from '../lib/lists/store';

/** Uma "loja" de listas por usuário logado (troca de conta = loja nova). */
export function ListsProvider({ username, children }: { username: string; children: ReactNode }) {
  const injected = useContext(ListsBackendContext);
  const { expireSession } = useAuth();
  const [store] = useState(() => new ListsStore(username, injected ?? defaultListsBackend()));

  useEffect(() => store.setSessionEndedHandler(() => void expireSession()), [store, expireSession]);

  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  return <ListsContext.Provider value={store}>{children}</ListsContext.Provider>;
}
