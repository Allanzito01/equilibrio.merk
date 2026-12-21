import { render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BrandBlock } from './BrandBlock';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const shapes = (svg: string) => [...svg.matchAll(/\b(d|cx|cy|r|transform)="([^"]+)"/g)].map((m) => `${m[1]}=${m[2]}`);

describe('logo B2', () => {
  it('BrandBlock mostra o logo B2 como SVG decorativo, e o nome continua em texto', () => {
    const { container, getByRole } = render(<BrandBlock />);
    const svg = container.querySelector('svg.login__logo');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).not.toMatch(/^e\./);
    expect(getByRole('heading', { level: 1 })).toHaveTextContent('equilibrio.merk');
  });

  it('o SVG inline é o mesmo desenho de src/assets/logo-b2.svg e de docs/design/logo/opcao-b2.svg', () => {
    const { container } = render(<BrandBlock />);
    const inline = container.querySelector('svg.login__logo')?.outerHTML ?? '';
    const asset = read('src/assets/logo-b2.svg');
    expect(shapes(inline)).toEqual(shapes(asset));
    expect(asset).toBe(read('../docs/design/logo/opcao-b2.svg'));
  });

  it('favicon: só formas (sem <text> nem fonte), na paleta da marca', () => {
    const fav = read('public/favicon.svg');
    expect(fav).not.toMatch(/<text|font-family/);
    expect(fav).toContain('#17703c');
  });
});
