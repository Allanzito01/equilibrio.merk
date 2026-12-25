import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INK, PAPER } from '../lib/receipt/image';
import { contrast } from '../test/contrast';
import { appPath } from '../test/paths';

/*
 * O cupom continua papel claro nos dois temas (cores fixas em receipt.css), então o
 * contraste AA vale igual no claro e no escuro. Sem fonte externa (CSP default-src 'none').
 */
const css = readFileSync(appPath('src/styles/receipt.css'), 'utf8');
const vars: Record<string, string> = {};
for (const m of css.matchAll(/--(receipt-[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) vars[m[1] as string] = (m[2] as string).toLowerCase();

describe('cupom: cores e fonte', () => {
  it.each(['receipt-ink', 'receipt-muted', 'receipt-danger'])('%s sobre o papel tem contraste ≥ 4.5:1', (name) => {
    expect(vars[name], name).toBeDefined();
    expect(contrast(vars[name] as string, vars['receipt-paper'] as string)).toBeGreaterThanOrEqual(4.5);
  });

  it('a imagem PNG usa as mesmas cores do papel e da tinta', () => {
    expect(PAPER).toBe(vars['receipt-paper']);
    expect(INK).toBe(vars['receipt-ink']);
  });

  it('não depende do tema escuro nem de fonte externa', () => {
    expect(css).not.toMatch(/prefers-color-scheme/);
    expect(css).not.toMatch(/@font-face|url\(/);
    expect(css).toMatch(/color-scheme:\s*light/);
    expect(css).toMatch(/font-family:\s*var\(--font-mono\)/);
  });
});
