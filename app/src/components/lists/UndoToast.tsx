import { useEffect, useRef } from 'react';
import { UNDO_MS } from '../../lib/lists/use-delete-undo';

/**
 * "Item excluído · Desfazer", grudado acima do total por 5 s. O anúncio para o leitor de tela sai na
 * linha de status da lista (aqui não há aria-live, para não ler duas vezes). Se a exclusão veio do
 * teclado, o foco vem para o "Desfazer" (a linha do item sumiu); ao sumir, ele volta para o conteúdo.
 */
export function UndoToast({
  name,
  focus,
  onUndo,
  onClose,
}: {
  name: string;
  focus: boolean;
  onUndo: () => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (focus) undoButton.current?.focus();
  }, [focus]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (root.current?.contains(document.activeElement)) document.getElementById('conteudo')?.focus();
      onClose();
    }, UNDO_MS);
    return () => clearTimeout(timer);
  }, [onClose]);

  return (
    <div ref={root} className="undo-toast" data-testid="undo-toast">
      <p className="undo-toast__text">
        Item excluído
        <span className="sr-only">
          : <bdi>{name}</bdi>
        </span>
      </p>
      <span aria-hidden="true" className="undo-toast__dot">
        ·
      </span>
      <button
        ref={undoButton}
        type="button"
        className="undo-toast__undo"
        aria-label={`Desfazer a exclusão de ${name}`}
        onClick={() => {
          const inside = root.current?.contains(document.activeElement);
          onUndo();
          if (inside) document.getElementById('conteudo')?.focus();
        }}
      >
        Desfazer
      </button>
    </div>
  );
}
