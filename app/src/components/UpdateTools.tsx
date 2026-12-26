import { useEffect, useState } from 'react';
import { pendingChanges } from '../lib/pwa/pending';
import { useUpdateControls } from '../lib/pwa/update-context';
import { APP_VERSION } from '../lib/version';
import { Button } from './Button';

/** Tempo que o aviso curto ("toast") fica na tela. */
export const TOAST_MS = 6_000;

/**
 * "Verificar atualizações" e "Recarregar o app": no app instalado (tela cheia no Android e
 * no iPhone) não existe Ctrl+F5 nem como limpar o cache pelo navegador.
 *  - discreet: dois links pequenos (tela de entrada, perto do rodapé);
 *  - card: seção da tela Minha conta.
 * Fora do UpdateProvider (testes de tela) não aparece.
 */
export function UpdateTools({ variant }: { variant: 'card' | 'discreet' }) {
  const controls = useUpdateControls();
  const [busy, setBusy] = useState<'check' | 'reload' | null>(null);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  if (!controls) return null;

  const onCheck = async () => {
    setBusy('check');
    setToast('');
    const result = await controls.checkNow();
    setBusy(null);
    if (result === 'current') setToast(`Você já está na versão ${APP_VERSION}.`);
    else if (result === 'unknown') setToast('Não foi possível verificar agora. Confira a internet e tente de novo.');
    // 'update': o aviso "Nova versão disponível" abre sozinho.
  };

  const onReload = async () => {
    setBusy('reload');
    setToast(pendingChanges() > 0 ? 'Enviando suas alterações e recarregando o app…' : 'Recarregando o app…');
    await controls.reloadApp();
  };

  const status = (
    <p className={variant === 'discreet' ? 'update-toast update-toast--small' : 'update-toast'} role="status">
      {toast}
    </p>
  );

  if (variant === 'discreet') {
    return (
      <div className="update-tools update-tools--discreet">
        <p className="center">
          <button type="button" className="link-button" onClick={() => void onCheck()} disabled={busy !== null} aria-busy={busy === 'check' || undefined}>
            Verificar atualizações
          </button>
          {' · '}
          <button type="button" className="link-button" onClick={() => void onReload()} disabled={busy !== null} aria-busy={busy === 'reload' || undefined}>
            Recarregar o app
          </button>
        </p>
        {status}
      </div>
    );
  }

  return (
    <section className="card stack-sm update-tools" aria-labelledby="sec-atualizacoes">
      <h2 className="card__title" id="sec-atualizacoes">
        Atualizações
      </h2>
      <p>
        Você está na versão {APP_VERSION}. Se algo parecer travado, “Recarregar o app” limpa os arquivos guardados do app e abre de novo; sua
        sessão e as alterações ainda não enviadas continuam no aparelho.
      </p>
      <Button variant="secondary" block onClick={() => void onCheck()} loading={busy === 'check'} disabled={busy === 'reload'}>
        Verificar atualizações
      </Button>
      <Button variant="ghost" block onClick={() => void onReload()} loading={busy === 'reload'} disabled={busy === 'check'}>
        Recarregar o app
      </Button>
      {status}
    </section>
  );
}
