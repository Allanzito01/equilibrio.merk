import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { rootVersion } from '../test/paths';
import { AUTHOR_URL, CreditFooter } from './CreditFooter';


describe('CreditFooter', () => {
  it('mostra o texto de crédito com ano, marca e versão', () => {
    render(<CreditFooter year={2026} />);
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveTextContent(`© 2026 equilibrio.merk V ${rootVersion}`);
    expect(footer).toHaveTextContent('Desenvolvido com amor por AllanZito');
    expect(within(footer).getByText('.merk')).toHaveClass('tech');
  });

  it('usa a versão do package.json da raiz no selo "V x.y.z"', () => {
    render(<CreditFooter />);
    expect(screen.getByText(`V ${rootVersion}`)).toHaveClass('badge-version');
  });

  it('usa o ano atual por padrão', () => {
    render(<CreditFooter />);
    expect(screen.getByRole('contentinfo')).toHaveTextContent(`© ${new Date().getFullYear()}`);
  });

  it('link do autor abre em nova aba com segurança', () => {
    render(<CreditFooter />);
    const link = screen.getByRole('link', { name: 'AllanZito' });
    expect(link).toHaveAttribute('href', AUTHOR_URL);
    expect(link).toHaveAttribute('href', 'https://www.linkedin.com/in/allan-melo-684158b8/');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('coração é decorativo (aria-hidden) com texto alternativo "amor"', () => {
    const { container } = render(<CreditFooter />);
    const heart = container.querySelector('.credit-footer__heart');
    expect(heart?.tagName.toLowerCase()).toBe('svg');
    expect(heart).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('amor')).toHaveClass('sr-only');
  });
});
