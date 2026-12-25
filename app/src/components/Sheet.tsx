import { useEffect, useRef, type ReactNode } from 'react';
import { useDialogKeys } from '../lib/dialog';

/**
 * Folha que sobe do fim da tela (celular) ou modal (telas largas): cabe em 320×568 (max-height
 * 100dvh, ou a área visível quando o teclado abre), rola por dentro e o rodapé de ações fica sempre
 * visível. Foco preso; Esc e o fundo fecham; o campo com foco rola para a vista.
 */
export function Sheet({ labelledBy, onClose, children }: { labelledBy: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useDialogKeys(root, onClose);

  useEffect(() => {
    const body = document.body;
    const previous = body.style.overflow;
    body.style.overflow = 'hidden';
    // Teclado aberto: a área visível encolhe; a folha acompanha (--sheet-vh).
    const vv = window.visualViewport;
    const fit = () => {
      if (vv) root.current?.style.setProperty('--sheet-vh', `${Math.round(vv.height)}px`);
    };
    fit();
    vv?.addEventListener('resize', fit);
    return () => {
      body.style.overflow = previous;
      vv?.removeEventListener('resize', fit);
    };
  }, []);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as HTMLElement;
      // espera o teclado abrir e então traz o campo para a vista
      window.setTimeout(() => {
        if (document.activeElement === target && typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'nearest' });
      }, 250);
    };
    el.addEventListener('focusin', onFocusIn);
    return () => el.removeEventListener('focusin', onFocusIn);
  }, []);

  return (
    <div className="sheet-layer">
      <div className="sheet-backdrop" aria-hidden="true" onClick={onClose} />
      <div
        ref={root}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
      >
        {children}
      </div>
    </div>
  );
}
