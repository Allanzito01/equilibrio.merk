import { useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from '../lib/auth-context';
import { defaultListsBackend } from '../lib/lists/backend';
import { ListsBackendContext, ListsContext } from '../lib/lists/context';
import { ListsStore } from '../lib/lists/store';

/**
 * Uma "loja" de listas por conta logada (troca de conta = loja nova). O dono dos dados no
 * aparelho é o id da conta (QA-25); o username só migra a chave antiga.
 */
export function ListsProvider({ userId, username, children }: { userId?: string; username: string; children: ReactNode }) {
  const injected = useContext(ListsBackendContext);
  const { expireSession } = useAuth();
  const [store] = useState(
    () => new ListsStore({ userId: userId ?? `username:${username}`, username }, injected ?? defaultListsBackend()),
  );

  useEffect(() => store.setSessionEndedHandler(() => void expireSession()), [store, expireSession]);

  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  return <ListsContext.Provider value={store}>{children}</ListsContext.Provider>;
}
