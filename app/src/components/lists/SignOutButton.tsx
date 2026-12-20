import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../../lib/auth-context';
import { useListsState } from '../../lib/lists/context';
import { Button } from '../Button';
import { ConfirmBox } from '../ConfirmBox';

/** "Sair": se houver alterações das listas ainda não enviadas, avisa antes (elas se perdem). */
export function SignOutButton({ variant = 'button', label = 'Sair' }: { variant?: 'button' | 'header'; label?: string }) {
  const { signOut } = useAuth();
  const { pending } = useListsState();
  const [asking, setAsking] = useState(false);

  const onClick = () => {
    if (pending > 0) setAsking(true);
    else void signOut();
  };

  const confirm = asking ? (
    <ConfirmBox
      text={`${pending === 1 ? 'Há 1 alteração' : `Há ${pending} alterações`} das suas listas que ainda não foram enviadas (sem internet). Se sair agora, ${pending === 1 ? 'ela será perdida' : 'elas serão perdidas'}.`}
      yes="Sair mesmo assim"
      onYes={() => void signOut()}
      onCancel={() => setAsking(false)}
    />
  ) : null;
  // No cabeçalho, a confirmação aparece no topo do conteúdo (não dentro da barra).
  const main = confirm && variant === 'header' ? document.getElementById('conteudo') : null;

  return (
    <>
      {variant === 'header' ? (
        <button type="button" className="app-header__action" onClick={onClick}>
          {label}
        </button>
      ) : (
        <Button variant="ghost" block onClick={onClick}>
          {label}
        </Button>
      )}
      {main ? createPortal(confirm, main) : confirm}
    </>
  );
}
