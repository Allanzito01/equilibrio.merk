import { useEffect, useRef, useState } from 'react';
import type { ListOp, ListSection } from '../../lib/api-types';
import type { Placement } from '../../lib/categories/group';
import { isolate } from '../../lib/lists/ops';
import { Button } from '../Button';
import { SelectField } from '../SelectField';

/** Quanto tempo o aviso fica, se ninguém mexer nele. */
export const GROUP_TOAST_MS = 8_000;
const NO_SECTION = '';

/**
 * Aviso discreto depois de agrupar: "Adicionado em Limpeza · Trocar". "Trocar" abre a escolha da
 * sublista; mover ensina a conta (o servidor aprende na op). Se a sublista foi criada só para
 * esse item e fica vazia, ela sai junto (vai para a lixeira).
 */
export function GroupToast({
  placed,
  sections,
  liveIn,
  mutate,
  onClose,
}: {
  placed: Placement[];
  sections: ListSection[];
  /** Quantos itens vivos há na sublista (para saber se a criada fica vazia). */
  liveIn: (sectionId: string) => number;
  mutate: (ops: ListOp[], ok?: string) => boolean;
  onClose: () => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const one = placed.length === 1 ? placed[0] : null;
  const [target, setTarget] = useState(one?.sectionId ?? NO_SECTION);
  const root = useRef<HTMLDivElement>(null);

  // Some sozinho, a não ser que a pessoa esteja usando (foco dentro ou escolhendo).
  useEffect(() => {
    if (choosing) return;
    const timer = setTimeout(() => {
      if (!root.current?.contains(document.activeElement)) onClose();
    }, GROUP_TOAST_MS);
    return () => clearTimeout(timer);
  }, [choosing, onClose, placed]);

  // "Trocar": o foco vai para a escolha da sublista
  useEffect(() => {
    if (!choosing) return;
    root.current?.querySelector('select')?.focus();
    // a barra fixa do total cobre o fim da tela: traz a escolha para o meio
    root.current?.scrollIntoView?.({ block: 'center' });
  }, [choosing]);

  const groups = [...new Set(placed.map((p) => p.group))];
  const text = one
    ? `Adicionado em ${one.group}`
    : `${placed.length} itens agrupados: ${groups.join(', ')}`;

  const move = () => {
    if (!one) return;
    if (target === one.sectionId) {
      onClose();
      return;
    }
    const ops: ListOp[] = [{ op: 'item.update', id: one.itemId, sectionId: target || null }];
    if (one.created && liveIn(one.sectionId) <= 1) ops.push({ op: 'section.delete', id: one.sectionId });
    const where = sections.find((s) => s.id === target)?.name;
    if (mutate(ops, `"${isolate(one.name)}" foi para ${where ? isolate(where) : 'Sem sublista'}.`)) onClose();
  };

  return (
    <div ref={root} className="group-toast" role="status" aria-live="polite">
      {!choosing ? (
        <p className="group-toast__row">
          <span className="group-toast__text">{text}</span>
          {one && (
            <>
              <span aria-hidden="true"> · </span>
              <button type="button" className="group-toast__link" onClick={() => setChoosing(true)} aria-label={`Trocar a sublista de ${one.name}`}>
                Trocar
              </button>
            </>
          )}
          <button type="button" className="group-toast__close" onClick={onClose} aria-label="Fechar aviso">
            ×
          </button>
        </p>
      ) : (
        one && (
          <div className="stack-sm">
            <SelectField
              label={`Mover ${one.name} para`}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              onKeyDown={(e) => {
                // dentro do formulário "Novo item": Enter aqui é "Mover", não "Adicionar"
                if (e.key === 'Enter') {
                  e.preventDefault();
                  move();
                }
              }}
              options={[{ value: NO_SECTION, label: 'Sem sublista' }, ...sections.map((s) => ({ value: s.id, label: s.name }))]}
            />
            <div className="row">
              <Button onClick={move}>Mover</Button>
              <Button variant="ghost" onClick={onClose}>
                Cancelar
              </Button>
            </div>
          </div>
        )
      )}
    </div>
  );
}
