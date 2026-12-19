import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appPath } from '../test/paths';

/*
 * Garante contraste WCAG AA dos tokens nos temas claro e escuro:
 * texto normal ≥ 4.5:1; bordas de campo e elementos gráficos ≥ 3:1.
 * (O rodapé de crédito é cópia visual exigida pelo dono e fica fora deste teste.)
 */

const css = readFileSync(appPath('src/styles/tokens.css'), 'utf8');

function parseVars(block: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const m of block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) vars[m[1] as string] = (m[2] as string).toLowerCase();
  return vars;
}

const darkStart = css.indexOf('@media (prefers-color-scheme: dark)');
const light = parseVars(css.slice(0, darkStart));
const dark = { ...light, ...parseVars(css.slice(darkStart)) };

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-2'],
  ['text-muted', 'bg'],
  ['text-muted', 'surface'],
  ['text-muted', 'surface-2'],
  ['link', 'surface'],
  ['link', 'bg'],
  ['link', 'surface-2'],
  ['on-brand', 'brand-strong'],
  ['on-brand', 'brand-stronger'],
  ['info-text', 'info-bg'],
  ['success-text', 'success-bg'],
  ['warning-text', 'warning-bg'],
  ['danger-text', 'danger-bg'],
  ['danger-text', 'surface'],
  ['surface', 'danger-text'],
];

const GRAPHIC_PAIRS: [string, string][] = [
  ['border-strong', 'surface'],
  ['border-strong', 'bg'],
  ['focus', 'surface'],
  ['focus', 'bg'],
  ['brand', 'surface-2'],
  ['brand-strong', 'surface'],
  ['meter-ok', 'meter-track'],
  ['meter-warning', 'meter-track'],
  ['meter-over', 'meter-track'],
  ['warning-border', 'warning-bg'],
  ['danger-border', 'danger-bg'],
];

describe.each([
  ['claro', light],
  ['escuro', dark],
])('tema %s', (_name, vars) => {
  it.each(TEXT_PAIRS)('texto %s sobre %s ≥ 4.5:1', (fg, bg) => {
    expect(vars[fg], fg).toBeDefined();
    expect(vars[bg], bg).toBeDefined();
    expect(contrast(vars[fg] as string, vars[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(GRAPHIC_PAIRS)('gráfico %s sobre %s ≥ 3:1', (fg, bg) => {
    expect(contrast(vars[fg] as string, vars[bg] as string)).toBeGreaterThanOrEqual(3);
  });
});

describe('marca', () => {
  it('verde-base #1f8a4c', () => {
    expect(light.brand).toBe('#1f8a4c');
  });
});
