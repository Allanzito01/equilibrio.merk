import { describe, expect, it } from 'vitest';
import { formatBRL } from './format';
import { limitLevel, limitPercent } from './limit';

describe('formatBRL', () => {
  it('formata centavos em reais', () => {
    expect(formatBRL(24700)).toBe('R$ 247,00');
    expect(formatBRL(123456)).toBe('R$ 1.234,56');
    expect(formatBRL(5)).toBe('R$ 0,05');
  });
});

describe('limite', () => {
  it('calcula o percentual arredondando para baixo', () => {
    expect(limitPercent(24700, 30000)).toBe(82);
    expect(limitPercent(100, 0)).toBe(0);
  });

  it('classifica em verde / amarelo / vermelho', () => {
    expect(limitLevel(79)).toBe('ok');
    expect(limitLevel(80)).toBe('warning');
    expect(limitLevel(99)).toBe('warning');
    expect(limitLevel(100)).toBe('over');
  });
});
