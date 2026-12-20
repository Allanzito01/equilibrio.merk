import { Button } from './Button';

export interface ConfirmBoxProps {
  text: string;
  yes: string;
  onYes: () => void;
  onCancel: () => void;
  busy?: boolean;
  /** Ação perigosa (botão vermelho). */
  danger?: boolean;
}

/** Confirmação na própria tela (sem janela), para ações que não dá para desfazer. */
export function ConfirmBox({ text, yes, onYes, onCancel, busy = false, danger = true }: ConfirmBoxProps) {
  return (
    <div className="confirm" role="group" aria-label="Confirmação">
      <p>{text}</p>
      <div className="stack-sm">
        <Button variant={danger ? 'danger' : 'primary'} block loading={busy} onClick={onYes}>
          {yes}
        </Button>
        <Button variant="ghost" block onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </div>
  );
}
