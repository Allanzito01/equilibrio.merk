import type { ReactNode } from 'react';
import { CookieNotice } from './CookieNotice';
import { CreditFooter } from './CreditFooter';

export interface PageLayoutProps {
  header?: ReactNode;
  children: ReactNode;
  /** Conteúdo grudado acima do crédito (ex.: rodapé de total). */
  dock?: ReactNode;
}

/**
 * Estrutura padrão de toda tela: cabeçalho, conteúdo e o "dock" no fim
 * (rodapé de total, quando houver, imediatamente acima do rodapé de crédito).
 */
export function PageLayout({ header, children, dock }: PageLayoutProps) {
  return (
    <div className="app-shell">
      <a className="skip-link" href="#conteudo">
        Pular para o conteúdo
      </a>
      {header}
      <main id="conteudo" className="app-main" tabIndex={-1}>
        {children}
      </main>
      <div className="app-dock">
        <CookieNotice />
        {dock}
        <CreditFooter />
      </div>
    </div>
  );
}
