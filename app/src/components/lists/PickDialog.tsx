import { useEffect, useId, useRef } from 'react';
import { Button } from '../Button';
import { useDialogKeys } from '../../lib/dialog';

/** "Marcar Arroz como pego?" depois de salvar o preço. Foco em "Sim"; Esc = "Agora não". */
export function PickDialog({ name, onYes, onNo }: { name: string; onYes: () => void; onNo: () => void }) {
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => yes.current?.focus(), []);
  useDialogKeys(root, onNo);
  return (
    <div className="sheet-layer">
      <div className="sheet-backdrop" aria-hidden="true" onClick={onNo} />
      <div
        ref={root}
        className="sheet sheet--small"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="sheet__body">
          <h2 className="sheet__title" id={titleId}>
            Marcar <em><bdi>{name}</bdi></em> como pego?
          </h2>
        </div>
        <div className="sheet__footer">
          <button ref={yes} type="button" className="btn btn--primary btn--block" onClick={onYes}>
            Sim, marcar
          </button>
          <Button variant="secondary" block onClick={onNo}>
            Agora não
          </Button>
        </div>
      </div>
    </div>
  );
}
