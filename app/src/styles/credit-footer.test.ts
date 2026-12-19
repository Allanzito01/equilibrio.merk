import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appPath } from '../test/paths';
import { contrast } from '../test/contrast';

/*
 * O rodapé de crédito é translúcido (fundo rgba .8): o fundo real é a mistura com a cor da
 * página por trás. Conferimos o texto contra essa mistura nos dois temas (AA: ≥ 4.5:1).
 */

const css = readFileSync(appPath('src/styles/credit-footer.css'), 'utf8');
const tokens = readFileSync(appPath('src/styles/tokens.css'), 'utf8');

type Rgba = [number, number, number, number];

function rgba(block: RegExp): Rgba {
  const m = block.exec(css);
  if (!m) throw new Error(`não achei ${block}`);
  const parts = (m[1] as string).split(',').map((p) => parseFloat(p.trim()));
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 1];
}

const footerBg = rgba(/\.credit-footer \{[^}]*?background: rgba\(([^)]+)\)/);
const textColor = rgba(/\.credit-footer__info \{[^}]*?color: rgba\(([^)]+)\)/);
const techColor = rgba(/\.credit-footer \.tech \{[^}]*?color: rgba\(([^)]+)\)/);

function tokenHex(name: string, dark: boolean): string {
  const darkStart = tokens.indexOf('@media (prefers-color-scheme: dark)');
  const part = dark ? tokens.slice(darkStart) : tokens.slice(0, darkStart);
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(part);
  if (!m) throw new Error(`token ${name} ausente`);
  return m[1] as string;
}

const hexToRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const toHex = (rgb: number[]) => `#${rgb.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const over = (top: Rgba, under: [number, number, number]) => under.map((u, i) => (top[i] as number) * top[3] + u * (1 - top[3]));

describe.each([
  ['claro', false],
  ['escuro', true],
])('rodapé de crédito — tema %s', (_name, dark) => {
  const page = hexToRgb(tokenHex('bg', dark));
  const bg = over(footerBg, page);
  const text = over(textColor, bg as [number, number, number]);

  it('texto cinza com contraste AA (≥ 4.5:1) sobre o fundo real', () => {
    expect(contrast(toHex(text), toHex(bg))).toBeGreaterThanOrEqual(4.5);
  });

  it('link e selo da versão (#86efac) também ≥ 4.5:1', () => {
    expect(contrast('#86efac', toHex(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('cor aprovada pelo dono', () => {
  it('texto rgba(170,174,184,1) e fundo rgba(11,17,32,.8) do original', () => {
    expect(textColor).toEqual([170, 174, 184, 1]);
    expect(footerBg).toEqual([11, 17, 32, 0.8]);
  });

  it('".merk" usa o mesmo cinza AA, sem opacidade (o axe acusava contraste ~2:1)', () => {
    expect(techColor).toEqual(textColor);
    expect(css).not.toMatch(/\.tech \{[^}]*opacity/);
  });
});
