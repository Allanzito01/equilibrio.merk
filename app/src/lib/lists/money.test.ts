import { describe, expect, it } from 'vitest';
import {
  cartTotal,
  estimateTotal,
  formatQuantity,
  lineCents,
  parsePriceCents,
  parseQuantity,
  priceInputValue,
  quantityInputProblem,
  quantityProblem,
} from './money';

describe('valor da linha (centavos, meio-para-cima — igual ao banco)', () => {
  it.each([
    [0.333, 1299, 433], // 432,567 → 433
    [1, 1299, 1299],
    [2, 249, 498],
    [0.5, 1790, 895],
    [1.5, 333, 500], // 499,5 → 500 (meio sobe)
    [0.001, 499, 0], // 0,499 → 0
    [0.001, 500, 1], // 0,5 → 1
    [1.2, 899, 1079], // 1078,8 → 1079
    [9999, 99_999_999, 999_899_990_001],
  ])('%s × %s = %s', (q, p, expected) => {
    expect(lineCents(q, p)).toBe(expected);
  });

  it('não sofre com ponto flutuante (0,1 + 0,2 casos)', () => {
    expect(lineCents(0.3, 100)).toBe(30);
    expect(lineCents(0.7, 1005)).toBe(704); // 703,5 → 704
  });
});

describe('totais', () => {
  const items = [
    { quantity: 2, priceCents: 500, checked: true },
    { quantity: 1, priceCents: 1000, checked: false },
    { quantity: 3, priceCents: null, checked: true },
  ];
  it('carrinho soma só marcados com preço; estimativa soma todos com preço', () => {
    expect(cartTotal(items)).toBe(1000);
    expect(estimateTotal(items)).toBe(2000);
  });
});

describe('quantidade e unidade', () => {
  it('decimal só em kg/g/L/ml, até 3 casas', () => {
    expect(quantityProblem(1.5, 'kg')).toBeNull();
    expect(quantityProblem(0.125, 'L')).toBeNull();
    expect(quantityProblem(1.2345, 'g')).toMatch(/3 casas/);
    expect(quantityProblem(1.5, 'un')).toMatch(/inteiro/);
    expect(quantityProblem(2, 'duzia')).toBeNull();
    expect(quantityProblem(0, 'un')).toMatch(/maior que zero/);
    expect(quantityProblem(10000, 'un')).toMatch(/9999/);
  });

  it('lê e mostra no formato brasileiro', () => {
    expect(parseQuantity('1,5')).toBe(1.5);
    expect(parseQuantity('2')).toBe(2);
    expect(parseQuantity('abc')).toBeNaN();
    expect(parseQuantity('1,2345')).toBeNaN();
    expect(formatQuantity(1.5)).toBe('1,5');
    expect(formatQuantity(0.333)).toBe('0,333');
  });

  it('texto digitado → erro (mesma regra no editor e no "Adicionar item")', () => {
    expect(quantityInputProblem('2', 'un')).toBeNull();
    expect(quantityInputProblem('1,5', 'kg')).toBeNull();
    expect(quantityInputProblem(' 0.25 ', 'L')).toBeNull();
    expect(quantityInputProblem('2,5', 'un')).toBe('Em "un" a quantidade precisa ser um número inteiro.');
    expect(quantityInputProblem('', 'un')).toBe('Digite um número, por exemplo 2 ou 1,5.');
    expect(quantityInputProblem('1,2345', 'kg')).toBe('Digite um número, por exemplo 2 ou 1,5.');
    expect(quantityInputProblem('0', 'un')).toMatch(/maior que zero/);
  });
});

describe('preço digitado', () => {
  it.each([
    ['12,99', 1299],
    ['12,9', 1290],
    ['12', 1200],
    ['R$ 3,50', 350],
    ['1.234,56', 123456],
    ['0,05', 5],
    ['4.5', 450],
  ])('"%s" → %s centavos', (text, cents) => {
    expect(parsePriceCents(text)).toBe(cents);
  });
  it('vazio = sem preço; lixo = inválido', () => {
    expect(parsePriceCents('  ')).toBeNull();
    expect(parsePriceCents('12,999')).toBeNaN();
    expect(parsePriceCents('-3')).toBeNaN();
  });
  it('mostra no campo com vírgula', () => {
    expect(priceInputValue(1299)).toBe('12,99');
    expect(priceInputValue(null)).toBe('');
  });
});
