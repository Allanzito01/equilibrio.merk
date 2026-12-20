import { useState } from 'react';
import { useAuth } from '../../lib/auth-context';
import { useListsState } from '../../lib/lists/context';
import { Button } from '../Button';
import { ConfirmBox } from '../ConfirmBox';

/** "Sair": se houver alterações das listas ainda não enviadas, avisa antes (elas se perdem). */
export function SignOutButton({ variant = 'button' }: { variant?: 'button' | 'header' }) {
  const { signOut } = useAuth();
  const { pending } = useListsState();
  const [asking, setAsking] = useState(false);

  const onClick = () => {
    if (pending > 0) setAsking(true);
    else void signOut();
  };

  return (
    <>
      {variant === 'header' ? (
        <button type="button" className="app-header__action" onClick={onClick}>
          Sair
        </button>
      ) : (
        <Button variant="ghost" block onClick={onClick}>
          Sair
        </Button>
      )}
      {asking && (
        <ConfirmBox
          text={`${pending === 1 ? 'Há 1 alteração' : `Há ${pending} alterações`} das suas listas que ainda não foram enviadas (sem internet). Se sair agora, ${pending === 1 ? 'ela será perdida' : 'elas serão perdidas'}.`}
          yes="Sair mesmo assim"
          onYes={() => void signOut()}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  );
}
