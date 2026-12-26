import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogKeys } from '../lib/dialog';
import type { UpdateStatus } from '../lib/pwa/update';
import { Button } from './Button';

export interface UpdateDialogProps {
  /** Versão nova, se conhecida ("1.3.0"). */
  version: string | null;
  status: UpdateStatus | null;
  pending: number;
  onUpdate: () => void;
  onLater: () => void;
}

const changesLabel = (n: number) => (n === 1 ? '1 alteração' : `${n} alterações`);

/**
 * Modal "Nova versão disponível". Fica fora do #root (portal), que vira `inert` enquanto ele
 * está aberto; o foco começa em "OK, atualizar" e fica preso no diálogo; Esc = "Depois".
 */
export function UpdateDialog({ version, status, pending, onUpdate, onLater }: UpdateDialogProps) {
  const titleId = useId();
  const textId = useId();
  const root = useRef<HTMLDivElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  const busy = status !== null;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const app = document.getElementById('root');
    app?.setAttribute('inert', '');
    ok.current?.focus();
    return () => {
      app?.removeAttribute('inert');
      previous?.focus?.();
    };
  }, []);
  useDialogKeys(root, busy ? () => undefined : onLater);

  return createPortal(
    <div className="sheet-layer update-dialog">
      <div className="sheet-backdrop" aria-hidden="true" />
      <div ref={root} className="sheet sheet--small" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}>
        <div className="sheet__body stack-sm">
          <h2 className="sheet__title" id={titleId}>
            Nova versão disponível
          </h2>
          <p id={textId}>
            {version
              ? `O equilibrio.merk foi atualizado para a versão ${version}. Toque em OK para carregar as novidades.`
              : 'O equilibrio.merk foi atualizado. Toque em OK para carregar as novidades.'}
          </p>
          <p className="meta" role="status">
            {status === 'sending'
              ? `Enviando suas alterações… (${changesLabel(pending)})`
              : status === 'updating'
                ? pending > 0
                  ? `Atualizando… ${changesLabel(pending)} ${pending === 1 ? 'continua guardada' : 'continuam guardadas'} no aparelho e ${pending === 1 ? 'vai' : 'vão'} depois.`
                  : 'Atualizando…'
                : ''}
          </p>
        </div>
        <div className="sheet__footer">
          <button ref={ok} type="button" className="btn btn--primary btn--block"
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            onClick={() => !busy && onUpdate()}
          >
            {busy && <span className="btn__spinner" aria-hidden="true" />}
            OK, atualizar
          </button>
          <Button variant="secondary" block disabled={busy} onClick={onLater}>
            Depois
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
