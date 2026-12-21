import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { rootVersion } from '../test/paths';
import { AUTHOR_URL, CreditFooter } from './CreditFooter';
import { readFileSync } from 'node:fs';
import { appPath } from '../test/paths';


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

  it('contatos: WhatsApp, GitHub e LinkedIn com ícone SVG próprio, nova aba segura e nome claro', () => {
    const { container } = render(<CreditFooter />);
    const cases: [string, string][] = [
      ['WhatsApp do desenvolvedor (abre em nova aba)', 'https://wa.me/5521965087659'],
      ['GitHub do desenvolvedor (abre em nova aba)', 'https://github.com/Allanzito01'],
      ['LinkedIn do desenvolvedor (abre em nova aba)', AUTHOR_URL],
    ];
    for (const [name, href] of cases) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      const svg = link.querySelector('svg');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
    }
    // nada carregado de fora (CSP default-src 'none')
    expect(container.innerHTML).not.toMatch(/<img|<use|xlink:href|https:\/\/[^"]*\.(svg|png|woff)/);
    // "AllanZito" continua sendo o link do LinkedIn
    expect(screen.getByRole('link', { name: 'AllanZito' })).toHaveAttribute('href', AUTHOR_URL);
  });

  it('ícones: alvo de toque de 44 px no celular e a mesma cor AA do link', () => {
    const css = readFileSync(appPath('src/styles/credit-footer.css'), 'utf8');
    const mobile = css.slice(css.indexOf('@media (max-width: 768px)'));
    expect(mobile).toMatch(/\.credit-footer__icon \{\s*width: 44px;\s*height: 44px;/);
    expect(css).toMatch(/\.credit-footer__icon \{[^}]*color: #86efac;/);
  });
});
