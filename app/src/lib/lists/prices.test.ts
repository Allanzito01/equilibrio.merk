import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ListItem, Market, PricePoint, Unit } from '../api-types';
import {
  basePriceCents,
  baseUnit,
  compareMarkets,
  estimateWithHistory,
  indexPrices,
  isCanonicalKey,
  itemKey,
  lastPriceFor,
  lastPriceUse,
  lineFromBase,
  priceForUnit,
  priceSummaryFrom,
  ReadInputError,
  suggestionsFrom,
} from './prices';
import { lineCents } from './money';

/* Vetores comuns com o banco (migration 0015): itemKey() precisa dar EXATAMENTE o mesmo. */
// Os testes rodam na pasta app/ (npm --prefix app test); o banco fica em ../supabase.
const fixtureUrl = resolve(process.cwd(), '../supabase/tests/fixtures/item-key-vectors.json');
const fixture = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as { vectors: { input: string; key: string | null; note?: string }[] };

describe('itemKey (D9) — igual ao app_private.item_key', () => {
  it('tem os vetores comuns do banco', () => {
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(30);
  });

  it.each(fixture.vectors.filter((v) => !v.input.includes('\u0000')).map((v) => [v.note ?? v.input, v] as const))('%s', (_label, v) => {
    expect(itemKey(v.input)).toBe(v.key);
  });

  it('dá o mesmo que a referência JS do banco (supabase/tests/support/item-key.mjs) em textos variados', async () => {
    // Import relativo literal: o Vite resolve (a raiz do app/ fica dentro do repositório).
    // @ts-expect-error -- referência em JS do banco, sem declaração de tipos
    const ref = (await import('../../../../supabase/tests/support/item-key.mjs')) as { itemKey: (s: string) => string | null };
    const samples = [
      'Café  Pilão', 'ÇÃO ção', 'Ýogurte', 'Straße', 'İstanbul', 'ǅemal', 'Ⅻ', 'ＡＢＣ', '\u00a0leite\u2003',
      '...Leite!!!', '"Arroz" (5kg)', 'a\u0301gua', '\u200bpão\ufeff', '«Feijão»', '¿qué?', 'tab\tquebra\nlinha',
      '🍎 maçã 🍎', '—', '   ', 'Ω ohm', 'K kelvin', 'ﬁ', 'Ǆ', 'ÿ', 'Ü Ö Ä', 'çÇñÑ', 'x\u0085y', 'x\u2028y',
    ];
    for (const s of samples) expect(itemKey(s), JSON.stringify(s)).toBe(ref.itemKey(s));
  });

  it('não usa toLowerCase nem normalize: só a tabela do português', () => {
    expect(itemKey('CAFÉ PILÃO')).toBe('cafe pilao');
    expect(itemKey('Ýogurte')).toBe('Ýogurte');
    expect(itemKey('ŒUF')).toBe('Œuf');
    expect(itemKey('!!!')).toBeNull();
  });

  it('chave canônica (price_summary só aceita estas)', () => {
    expect(isCanonicalKey('cafe pilao')).toBe(true);
    expect(isCanonicalKey('Café')).toBe(false);
    expect(isCanonicalKey(' leite')).toBe(false);
    expect(isCanonicalKey('a'.repeat(81))).toBe(false);
    expect(isCanonicalKey(42)).toBe(false);
  });
});

describe('unidade-base (D8)', () => {
  it('g → kg e ml → L (×1000); as outras ficam', () => {
    expect(baseUnit('g')).toBe('kg');
    expect(baseUnit('ml')).toBe('L');
    expect(baseUnit('duzia')).toBe('duzia');
    expect(basePriceCents('g', 2)).toBe(2000);
    expect(basePriceCents('kg', 1299)).toBe(1299);
  });

  it('preço por unidade do item a partir do preço-base (meio-para-cima)', () => {
    expect(priceForUnit('kg', 1299)).toBe(1299);
    expect(priceForUnit('g', 2000)).toBe(2);
    expect(priceForUnit('g', 1500)).toBe(2); // 1,5 → 2
    expect(priceForUnit('g', 1499)).toBe(1);
  });

  it('valor da linha com o preço-base, inclusive acima de 2³¹', () => {
    expect(lineFromBase(500, 'g', 1798)).toBe(899); // 0,5 kg × 17,98
    expect(lineFromBase(0.333, 'kg', 1299)).toBe(433);
    expect(lineFromBase(1, 'g', 1500)).toBe(2); // 1,5 centavo → 2
    expect(lineFromBase(9999, 'ml', 99_999_999_000)).toBe(999_899_990_001); // 9,999 L × R$ 999.999.990,00
    expect(lineFromBase(2, 'un', 3_000_000_000)).toBe(6_000_000_000);
  });
});

/* ---------- RPCs de leitura ---------- */

const M1 = 'a1000000-0000-4000-8000-000000000001';
const M2 = 'a1000000-0000-4000-8000-000000000002';
const GONE = 'a1000000-0000-4000-8000-000000000009';
const markets: Market[] = [
  { id: M1, name: 'Mercado 1', note: null, position: 0, createdAt: '', updatedAt: '' },
  { id: M2, name: 'Mercado 2 (novo nome)', note: null, position: 1, createdAt: '', updatedAt: '' },
];
let seq = 0;
function point(name: string, unit: Unit, priceCents: number, marketId: string | null, boughtAt: string, marketName = 'retrato'): PricePoint {
  seq += 1;
  return {
    id: `b1000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    purchaseId: 'c1000000-0000-4000-8000-000000000001',
    marketId,
    marketName,
    name,
    nameKey: itemKey(name) as string,
    unit,
    baseUnit: baseUnit(unit),
    quantity: 1,
    unitPriceCents: basePriceCents(unit, priceCents),
    boughtAt,
  };
}

describe('price_summary (mesmas regras do banco)', () => {
  const points = [
    point('Tomate', 'kg', 899, M1, '2026-12-01T10:00:00Z'),
    point('tomate', 'g', 1, M2, '2026-12-10T10:00:00Z'), // 1 centavo/g = R$ 10,00/kg
    point('TOMATE', 'kg', 950, null, '2026-12-15T10:00:00Z', 'sem'), // sem mercado: só no "last"
    point('Tomate', 'un', 120, M1, '2026-12-16T10:00:00Z'), // outra unidade: outra linha
    point('Café', 'pacote', 1890, GONE, '2026-12-17T10:00:00Z', 'Mercado Velho'), // mercado apagado
  ];

  it('último geral, último por mercado (só mercados que existem) e nome atual do mercado', () => {
    const rows = priceSummaryFrom(points, markets, ['tomate', 'cafe']);
    expect(rows.map((r) => `${r.nameKey}/${r.baseUnit}`)).toEqual(['cafe/pacote', 'tomate/kg', 'tomate/un']);
    const kg = rows[1];
    expect(kg?.last).toMatchObject({ unitPriceCents: 950, marketId: null, unit: 'kg' });
    expect(kg?.markets).toEqual([
      { marketId: M2, marketName: 'Mercado 2 (novo nome)', unitPriceCents: 1000, boughtAt: '2026-12-10T10:00:00Z' },
      { marketId: M1, marketName: 'Mercado 1', unitPriceCents: 899, boughtAt: '2026-12-01T10:00:00Z' },
    ]);
    expect(rows[0]?.last).toMatchObject({ marketId: GONE, marketName: 'Mercado Velho' });
    expect(rows[0]?.markets).toEqual([]);
  });

  it('chave inválida é ignorada; null/[] → []; mais de 300 → erro (HTTP 400 no banco)', () => {
    expect(priceSummaryFrom(points, markets, ['Tomate', ' tomate', 42])).toEqual([]);
    expect(priceSummaryFrom(points, markets, null)).toEqual([]);
    expect(priceSummaryFrom(points, markets, [])).toEqual([]);
    expect(() => priceSummaryFrom(points, markets, Array.from({ length: 301 }, (_, i) => `k${i}`))).toThrow(ReadInputError);
    expect(priceSummaryFrom(points, markets, ['tomate', 'tomate']).length).toBe(2);
  });
});

describe('item_suggestions (D7)', () => {
  const points = [
    point('Café Pilão', 'pacote', 1890, M1, '2026-12-01T10:00:00Z'),
    point('cafe pilão', 'pacote', 1790, M1, '2026-12-05T10:00:00Z'),
    point('Café Melitta', 'pacote', 1990, M1, '2026-12-20T10:00:00Z'),
    point('Cafeteira', 'un', 9900, M1, '2026-11-01T10:00:00Z'),
    point('100% suco', 'L', 900, M1, '2026-11-01T10:00:00Z'),
  ];

  it('mais compradas primeiro, depois as recentes; nome e unidade da compra mais recente', () => {
    expect(suggestionsFrom(points, 'CAF')).toEqual([
      { name: 'cafe pilão', unit: 'pacote', times: 2, lastBoughtAt: '2026-12-05T10:00:00Z' },
      { name: 'Café Melitta', unit: 'pacote', times: 1, lastBoughtAt: '2026-12-20T10:00:00Z' },
      { name: 'Cafeteira', unit: 'un', times: 1, lastBoughtAt: '2026-11-01T10:00:00Z' },
    ]);
  });

  it('prefixo normalizado; % e _ são texto; até 8; 1 a 40 caracteres', () => {
    expect(suggestionsFrom(points, '  café p')).toHaveLength(1);
    expect(suggestionsFrom(points, '100%')).toHaveLength(1);
    expect(suggestionsFrom(points, '_')).toEqual([]);
    expect(suggestionsFrom(points, '...')).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => point(`Item ${i}`, 'un', 100, M1, '2026-12-01T10:00:00Z'));
    expect(suggestionsFrom(many, 'item')).toHaveLength(8);
    expect(() => suggestionsFrom(points, '')).toThrow(ReadInputError);
    expect(() => suggestionsFrom(points, 'a'.repeat(41))).toThrow(ReadInputError);
  });

  it('empate em vezes e data: desempata pela chave em ordem crescente, igual ao banco (QA-36)', () => {
    // Mesma compra (mesma data), criados em ordem: antes o simulado desempatava por id desc.
    const tied = Array.from({ length: 12 }, (_, i) => point(`Item ${i}`, 'un', 100, M1, '2026-12-01T10:00:00Z'));
    expect(suggestionsFrom(tied, 'item').map((s) => s.name)).toEqual(['Item 0', 'Item 1', 'Item 10', 'Item 11', 'Item 2', 'Item 3', 'Item 4', 'Item 5']);
    expect(suggestionsFrom([...tied].reverse(), 'item').map((s) => s.name)).toEqual(suggestionsFrom(tied, 'item').map((s) => s.name));
  });
});

/* ---------- uso na tela ---------- */

function listItem(name: string, quantity: number, unit: Unit, priceCents: number | null = null): ListItem {
  seq += 1;
  return {
    id: `d1000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    listId: 'e1000000-0000-4000-8000-000000000001',
    sectionId: null, name, quantity, unit, priceCents, checked: false, position: seq,
    deletedAt: null, createdAt: '', updatedAt: '',
  };
}

describe('último preço, estimativa e comparação (D4–D6)', () => {
  const points = [
    point('Arroz', 'pacote', 2390, M1, '2026-11-01T10:00:00Z'),
    point('Arroz', 'pacote', 2290, M2, '2026-12-01T10:00:00Z'),
    point('Feijão', 'pacote', 849, M1, '2026-11-01T10:00:00Z'),
    point('Feijão', 'pacote', 799, M2, '2026-12-01T10:00:00Z'),
    point('Tomate', 'kg', 899, M1, '2026-11-01T10:00:00Z'),
  ];
  const index = indexPrices(priceSummaryFrom(points, markets, ['arroz', 'feijao', 'tomate']));

  it('D4: prefere o mercado da lista; senão o último em qualquer mercado', () => {
    expect(lastPriceFor(index, { name: 'ARROZ', unit: 'pacote' }, M1)).toMatchObject({ unitPriceCents: 2390, sameMarket: true, marketName: 'Mercado 1' });
    expect(lastPriceFor(index, { name: 'arroz', unit: 'pacote' }, null)).toMatchObject({ unitPriceCents: 2290, sameMarket: false });
    expect(lastPriceFor(index, { name: 'Tomate', unit: 'kg' }, M2)).toMatchObject({ unitPriceCents: 899, sameMarket: false });
    expect(lastPriceFor(index, { name: 'Tomate', unit: 'g' }, null)).toMatchObject({ unitPriceCents: 899, baseUnit: 'kg' });
    expect(lastPriceFor(index, { name: 'Tomate', unit: 'un' }, null)).toBeNull(); // unidade incompatível
  });

  it('D5: estimativa usa o preço do item ou, sem ele, o último; conta quantos vieram do histórico', () => {
    const items = [listItem('Arroz', 2, 'pacote'), listItem('Feijão', 1, 'pacote', 1000), listItem('Tomate', 500, 'g'), listItem('Sal', 1, 'un')];
    expect(estimateWithHistory(items, index, M1)).toEqual({ cents: 2 * 2390 + 1000 + 450, fromHistory: 2 }); // 0,5 × 8,99 = 4,495 → 4,50
  });

  it('D6: cobertura e total por mercado; "Mais barato" só com cobertura completa', () => {
    const items = [listItem('Arroz', 1, 'pacote'), listItem('Feijão', 2, 'pacote')];
    const full = compareMarkets(items, index, markets);
    expect(full.markets.map((m) => [m.marketName, m.covered, m.totalCents, m.cheapest])).toEqual([
      ['Mercado 2 (novo nome)', 2, 2290 + 1598, true],
      ['Mercado 1', 2, 2390 + 1698, false],
    ]);
    expect(full.items.map((i) => i.best?.marketId)).toEqual([M2, M2]);

    const partial = compareMarkets([...items, listItem('Tomate', 1, 'kg')], index, markets);
    expect(partial.anyComplete).toBe(true);
    expect(partial.markets.map((m) => [m.marketName, m.covered, m.cheapest])).toEqual([
      ['Mercado 1', 3, true], // só ele tem todos: maior cobertura vem primeiro
      ['Mercado 2 (novo nome)', 2, false],
    ]);

    const none = compareMarkets([...items, listItem('Sal', 1, 'un')], index, markets);
    expect(none.anyComplete).toBe(false);
    expect(none.markets.every((m) => !m.cheapest)).toBe(true);
    expect(none.items.at(-1)?.best).toBeNull();
  });

  it('mercado apagado depois do resumo não entra na comparação', () => {
    const result = compareMarkets([listItem('Arroz', 1, 'pacote')], index, markets.slice(0, 1));
    expect(result.markets.map((m) => m.marketId)).toEqual([M1]);
  });
});

describe('lastPriceUse — "Usar" nunca preenche um preço diferente do lido (QA-35)', () => {
  it('kg/L/un/pacote: preenche sempre o preço como está', () => {
    expect(lastPriceUse('kg', 1.5, 4599)).toEqual({ kind: 'fill', priceCents: 4599 });
    expect(lastPriceUse('L', 2, 1291)).toEqual({ kind: 'fill', priceCents: 1291 });
    expect(lastPriceUse('pacote', 3, 849)).toEqual({ kind: 'fill', priceCents: 849 });
  });

  it('g/ml: preenche só quando o preço por kg/L é múltiplo de 1000 (cabe exato em ¢/g)', () => {
    expect(lastPriceUse('g', 300, 5000)).toEqual({ kind: 'fill', priceCents: 5 });
    expect(lastPriceUse('ml', 250, 2000)).toEqual({ kind: 'fill', priceCents: 2 });
    expect(lastPriceUse('g', 300, 0)).toEqual({ kind: 'fill', priceCents: 0 }); // 0 só vem de 0
  });

  it('os 3 casos do relatório viram "Usar em kg/L" com a linha igual à estimativa', () => {
    const cases: [number, 'g' | 'ml', number, number, number][] = [
      [300, 'g', 4590, 0.3, 1377],
      [1000, 'g', 399, 1, 399],
      [500, 'ml', 1290, 0.5, 645],
    ];
    for (const [q, unit, base, converted, line] of cases) {
      const use = lastPriceUse(unit, q, base);
      expect(use).toEqual({ kind: 'convert', unit: unit === 'g' ? 'kg' : 'L', quantity: converted, priceCents: base });
      expect(lineCents(converted, base)).toBe(line);
      expect(lineFromBase(q, unit, base)).toBe(line);
    }
  });

  it('conversão que não cabe em 3 casas (ou quantidade inválida/fora do teto): só a dica, sem preencher', () => {
    expect(lastPriceUse('g', 2.5, 899)).toEqual({ kind: 'hint', unit: 'kg' }); // 0,0025 kg
    expect(lastPriceUse('ml', 0.001, 899)).toEqual({ kind: 'hint', unit: 'L' });
    expect(lastPriceUse('g', Number.NaN, 899)).toEqual({ kind: 'hint', unit: 'kg' });
    expect(lastPriceUse('g', 1, 899)).toEqual({ kind: 'convert', unit: 'kg', quantity: 0.001, priceCents: 899 });
  });

  it('nunca devolve preço 0 a partir de um preço > 0, em 20 mil casos', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const units = ['g', 'ml', 'kg', 'L', 'un'] as const;
    for (let n = 0; n < 20000; n++) {
      const unit = units[n % units.length] as (typeof units)[number];
      const base = 1 + Math.floor(rnd() * 99_999_998);
      const q = 1 + Math.floor(rnd() * 9998);
      const use = lastPriceUse(unit, q, base);
      if (use.kind !== 'hint') {
        expect(use.priceCents).toBeGreaterThan(0);
        const line = use.kind === 'fill' ? lineCents(q, use.priceCents) : lineCents(use.quantity, use.priceCents);
        expect(line, `${q} ${unit} × ${base}`).toBe(lineFromBase(q, unit, base));
      }
    }
  });
});
