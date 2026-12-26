import { describe, expect, it } from 'vitest';
import { parsePriceBRL, readDigits, spokenPrice } from './price';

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
    // bug v1.2.0: texto bruto do Chrome Android / Safari iOS (em algarismos, de vários jeitos)
    ['15.50', 1550],
    ['15,50', 1550],
    ['R$ 15,50', 1550],
    ['R$15.50', 1550],
    ['15 reais e 50', 1550],
    ['15 e 50', 1550],
    ['quinze e cinquenta', 1550],
    ['15 reais e 50 centavos', 1550],
    ['15 50', 1550],
    ['15:50', 1550],
    ['15 ,50', 1550],
    ['15,50 reais', 1550],
    ['1.250,90', 125090],
    ['1,250.90', 125090],
    ['1.250', 125000],
    ['1,250', 125000],
    ['12.345,67', 1234567],
    ['1.234.567,89', null], // passa do teto de preço do app
    ['0,99', 99],
    ['99 centavos', 99],
    ['15.5', 1550],
    ['15,5', 1550],
    ['1234.5', 123450],
    // não entendeu
    ['', null],
    ['arroz', null],
    ['cento e vinte centavos', null],
    ['doze e cento e cinquenta', null],
    ['999999999', null],
  ];
  it('grupos de milhar errados não são preço; algarismos soltos depois do valor só viram centavos quando são 2', () => {
    expect(parsePriceBRL('12.34.5')).toBeNull();
    expect(parsePriceBRL('15 5')).toBe(1500);
    expect(parsePriceBRL('15 500')).toBe(1500);
  });
  for (const [text, cents] of cases) {
    it(`"${text}" → ${cents}`, () => expect(parsePriceBRL(text)).toBe(cents));
  }
});

describe('readDigits: separador com 1–2 dígitos é decimal; com 3 é milhar', () => {
  it.each([
    ['15', { amount: 15, cents: null, digits: 2 }],
    ['15.50', { amount: 15, cents: 50 }],
    ['15,5', { amount: 15, cents: 50 }],
    ['1.250', { amount: 1250, cents: null }],
    ['1,250.90', { amount: 1250, cents: 90 }],
    ['15:50', { amount: 15, cents: 50 }],
  ])('%s', (w, out) => expect(readDigits(w)).toEqual(out));
  it.each(['12.34.5', '1.2345', '12345.678,9', '15:5', 'abc'])('%s → null', (w) => expect(readDigits(w)).toBeNull());
});

describe('spokenPrice: o que o reconhecedor entregou → um texto', () => {
  it('junta finais em pedaços ("15", "50")', () => expect(spokenPrice(['15', '50'])).toBe('15 50'));
  it('tira a final repetida no começo da seguinte ("15", "15,50")', () => expect(spokenPrice(['15', '15,50'])).toBe('15,50'));
  it('sem final, vale o provisório', () => expect(spokenPrice([], ' 15,50 ')).toBe('15,50'));
  it('com final, o provisório não sobrescreve', () => expect(spokenPrice(['15,50'], '15')).toBe('15,50'));
  it('nada → vazio', () => expect(spokenPrice([], '')).toBe(''));
});
