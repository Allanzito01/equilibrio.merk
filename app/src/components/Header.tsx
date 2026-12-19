import type { ReactNode } from 'react';
import { Link } from '../lib/router';
import { IconBack } from './Icon';

export interface HeaderProps {
  title: string;
  /** Caminho interno para o botão "Voltar". */
  backTo?: string;
  actions?: ReactNode;
  /** Nível do título (1 por padrão; 2 quando há mais de uma tela na mesma página). */
  headingLevel?: 1 | 2;
}

export function Header({ title, backTo, actions, headingLevel = 1 }: HeaderProps) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <header className="app-header">
      <div className="app-header__inner">
        {backTo && (
          <Link to={backTo} className="app-header__back" aria-label="Voltar">
            <IconBack />
          </Link>
        )}
        <Heading className="app-header__title">{title}</Heading>
        {actions}
      </div>
    </header>
  );
}
