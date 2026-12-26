import { useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

/** Arrastar além desta fração da largura da linha (e soltar) abre as ações. */
export const SWIPE_OPEN_FRACTION = 0.3;
/** Movimento mínimo (px) para decidir entre arrastar a linha e rolar a página. */
export const SWIPE_SLOP = 8;

type Drag = {
  id: number;
  x: number;
  y: number;
  /** Deslocamento de partida: 0 (fechada) ou -largura das ações (aberta). */
  base: number;
  mode: 'pending' | 'drag' | 'scroll';
};

/**
 * Linha de lista com ações escondidas à direita (arrastar para a esquerda).
 * - Pointer events, sem biblioteca. Só vira arraste se o movimento é mais horizontal que vertical
 *   (`touch-action: pan-y` deixa a rolagem vertical com o navegador).
 * - Soltar depois de ~30% da largura abre (arrastar até o fim só revela, nunca executa nada);
 *   antes disso, volta. Tocar fora ou Esc fecha.
 * - Com as ações fechadas elas ficam `inert` (fora do Tab e do leitor de tela); o acesso por teclado
 *   é pelo botão "Mais ações" de quem usa este componente, que só muda `open`.
 * - Movimento com transição curta; sem transição em `prefers-reduced-motion` (CSS).
 */
export function SwipeRow({
  open,
  onOpenChange,
  actions,
  children,
  className,
  contentClassName,
  label,
  actionsId,
  actionsRef: outerActionsRef,
  extra,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Botões revelados (ficam atrás do conteúdo, à direita). */
  actions: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  /** Nome do grupo das ações ("Ações de Arroz"). */
  label: string;
  /** id do grupo das ações (para o aria-controls do "Mais ações"). */
  actionsId?: string;
  actionsRef?: MutableRefObject<HTMLDivElement | null>;
  /** Fora do conteúdo que arrasta (diálogos do item): não recebe os gestos. */
  extra?: ReactNode;
}) {
  const root = useRef<HTMLLIElement>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<Drag | null>(null);
  const dragged = useRef(false);
  const [offset, setOffset] = useState<number | null>(null); // px durante o arraste; null = posição de repouso

  // Com as ações fechadas, elas não recebem foco nem são lidas. Se o foco estava nelas, volta para
  // o botão do conteúdo marcado com data-swipe-return ("Mais ações").
  useEffect(() => {
    const panel = actionsRef.current;
    if (!panel) return;
    if (open) {
      panel.removeAttribute('inert');
      return;
    }
    const hadFocus = panel.contains(document.activeElement);
    panel.setAttribute('inert', '');
    if (hadFocus) root.current?.querySelector<HTMLElement>('[data-swipe-return]')?.focus();
  }, [open]);

  // Aberta: Esc fecha; o foco saindo da linha (Tab) fecha.
  useEffect(() => {
    const row = root.current;
    if (!open || !row) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onOpenChange(false);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && !row.contains(event.relatedTarget)) onOpenChange(false);
    };
    row.addEventListener('keydown', onKey);
    row.addEventListener('focusout', onFocusOut);
    return () => {
      row.removeEventListener('keydown', onKey);
      row.removeEventListener('focusout', onFocusOut);
    };
  }, [open, onOpenChange]);

  // Aberta: tocar fora fecha (inclusive começar a arrastar outra linha).
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (root.current && event.target instanceof Node && !root.current.contains(event.target)) onOpenChange(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open, onOpenChange]);

  const actionsWidth = () => actionsRef.current?.getBoundingClientRect().width ?? 0;
  const rowWidth = () => root.current?.getBoundingClientRect().width ?? 0;

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!event.isPrimary) return;
    dragged.current = false;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, base: open ? -actionsWidth() : 0, mode: 'pending' };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId || d.mode === 'scroll') return;
    const dx = event.clientX - d.x;
    const dy = event.clientY - d.y;
    if (d.mode === 'pending') {
      if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return;
      // Mais vertical que horizontal: é rolagem da página, a linha não mexe.
      if (Math.abs(dx) <= Math.abs(dy)) {
        d.mode = 'scroll';
        return;
      }
      d.mode = 'drag';
      dragged.current = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // ponteiro já solto (ou simulado): segue sem captura
      }
    }
    // Só para a esquerda; pode ir até a largura da linha (soltando, volta para a posição aberta).
    setOffset(Math.min(0, Math.max(-rowWidth(), d.base + dx)));
  };

  const finish = (event: ReactPointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    if (d.mode !== 'drag') return;
    setOffset(null);
    if (cancelled) return;
    const moved = Math.min(0, d.base + (event.clientX - d.x));
    const next = -moved >= rowWidth() * SWIPE_OPEN_FRACTION;
    if (next !== open) onOpenChange(next);
  };

  const style = offset === null ? undefined : { transform: `translateX(${offset}px)`, transition: 'none' };
  const classes = ['swipe-row', open ? 'swipe-row--open' : null, offset !== null ? 'swipe-row--dragging' : null, className].filter(Boolean).join(' ');

  return (
    <li
      ref={root}
      className={classes}
    >
      <div
        className={['swipe-row__content', contentClassName].filter(Boolean).join(' ')}
        style={style}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => finish(e, false)}
        onPointerCancel={(e) => finish(e, true)}
        onClickCapture={(event) => {
          // O clique que termina um arraste não marca o item nem abre nada.
          if (dragged.current) {
            dragged.current = false;
            event.preventDefault();
            event.stopPropagation();
          } else if (open && event.detail !== 0) {
            // Aberta: tocar no conteúdo só fecha (o teclado — detail 0 — segue normal).
            event.preventDefault();
            event.stopPropagation();
            onOpenChange(false);
          }
        }}
      >
        {children}
      </div>
      <div
        ref={(el) => {
          actionsRef.current = el;
          if (outerActionsRef) outerActionsRef.current = el;
        }}
        id={actionsId}
        className="swipe-row__actions"
        aria-hidden={open ? undefined : true}
        role="group"
        aria-label={label}
      >
        {actions}
      </div>
      {extra}
    </li>
  );
}
