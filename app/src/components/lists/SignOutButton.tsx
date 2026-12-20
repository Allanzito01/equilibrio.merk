import { useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../lib/auth-context';
import { ListsContext, useListsState } from '../../lib/lists/context';
import { Button } from '../Button';
import { ConfirmBox } from '../ConfirmBox';

/**
 * "Sair". Com alterações das listas ainda não enviadas, tenta enviar primeiro (até 3 s,
 * passando por cima da espera do agrupamento — QA-29) e só pede confirmação se ainda sobrar
 * algo, dizendo o motivo. Na espera do rate_limited não força o envio: confirma direto.
 */
export function SignOutButton({ variant = 'button', label = 'Sair' }: { variant?: 'button' | 'header'; label?: string }) {
  const { signOut } = useAuth();
  const store = useContext(ListsContext);
  const { pending } = useListsState();
  const [asking, setAsking] = useState(false);
  const [sending, setSending] = useState(false);

  const onClick = async () => {
    if (sending) return;
    if (!store || pending === 0) {
      void signOut();
      return;
    }
    setSending(true);
    const left = await store.sendPendingNow();
    setSending(false);
    if (left === 0) void signOut();
    else setAsking(true);
  };

  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const what = pending === 1 ? 'Há 1 alteração' : `Há ${pending} alterações`;
  const confirm = asking ? (
    <ConfirmBox
      text={`${what} das suas listas que ainda não ${pending === 1 ? 'foi enviada' : 'foram enviadas'}${offline ? ' (sem internet)' : ''}. Se sair agora, ${pending === 1 ? 'ela será perdida' : 'elas serão perdidas'}.`}
      yes="Sair mesmo assim"
      onYes={() => void signOut()}
      onCancel={() => setAsking(false)}
    />
  ) : null;
  // No cabeçalho, a confirmação aparece no topo do conteúdo (não dentro da barra).
  const main = confirm && variant === 'header' ? document.getElementById('conteudo') : null;
  const text = sending ? 'Enviando…' : label;

  return (
    <>
      {variant === 'header' ? (
        <button type="button" className="app-header__action" onClick={() => void onClick()} aria-busy={sending || undefined} disabled={sending}>
          {text}
        </button>
      ) : (
        <Button variant="ghost" block onClick={() => void onClick()} aria-busy={sending || undefined} disabled={sending}>
          {text}
        </Button>
      )}
      {main ? createPortal(confirm, main) : confirm}
    </>
  );
}
