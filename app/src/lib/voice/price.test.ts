import { describe, expect, it } from 'vitest';
import { parsePriceBRL } from './price';

describe('parsePriceBRL', () => {
  const cases: [string, number | null][] = [
    // do card
    ['doze e noventa', 1290],
    ['doze reais e noventa centavos', 1290],
    ['um real e cinquenta', 150],
    ['R$ 7,99', 799],
    ['dezenove', 1900],
    ['noventa e nove centavos', 99],
    ['mil e duzentos', 120000],
    // mais frases reais
    ['vinte e cinco', 2500],
    ['vinte e cinco e noventa', 2590],
    ['dois e cinquenta', 250],
    ['dez e cinquenta', 1050],
    ['um e noventa e nove', 199],
    ['cento e doze', 11200],
    ['cento e doze e trinta', 11230],
    ['duzentos e cinquenta reais', 25000],
    ['quarenta e cinco reais e noventa centavos', 4590],
    ['doze reais noventa', 1290],
    ['dois reais', 200],
    ['cinquenta centavos', 50],
    ['custa doze e noventa', 1290],
    ['o preço é 4,50', 450],
    ['R$7,90', 790],
    ['7.99', 799],
    ['7,9', 790],
    ['12', 1200],
    ['1.200', 120000],
    ['1.200,50', 120050],
    ['12 reais e 90 centavos', 1290],
    ['99 centavos', 99],
    ['dois mil', 200000],
    ['dois mil e quinhentos', 250000],
    ['mil duzentos e trinta e quatro', 123400],
    ['Doze E Noventa', 1290],
    ['três e vinte', 320],
    // não entendeu
    ['', null],
    ['arroz', null],
    ['cento e vinte centavos', null],
    ['doze e cento e cinquenta', null],
    ['999999999', null],
  ];
  for (const [text, cents] of cases) {
    it(`"${text}" → ${cents}`, () => expect(parsePriceBRL(text)).toBe(cents));
  }
});
