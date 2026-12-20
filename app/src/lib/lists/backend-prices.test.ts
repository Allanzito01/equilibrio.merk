import { describe, expect, it } from 'vitest';
import { mapList, mapPriceRow, mapPurchase, mapSuggestion } from './backend';

describe('leituras da Parte 3 (snake_case do banco → app)', () => {
  it('price_summary: converte, aceita preço-base acima de 2³¹ e ignora linhas estranhas', () => {
    const row = {
      name_key: 'tomate',
      base_unit: 'kg',
      last: { unit_price_cents: 3_000_000_000, market_id: null, market_name: 'Feira', bought_at: '2026-12-10T10:00:00Z', unit: 'g' },
      markets: [
        { market_id: 'm1', market_name: 'Central', unit_price_cents: '899', bought_at: '2026-12-01T10:00:00Z' },
        { market_id: 'm2', unit_price_cents: -1, bought_at: 'x' }, // preço inválido: fica de fora
        'lixo',
      ],
    };
    expect(mapPriceRow(row)).toEqual({
      nameKey: 'tomate',
      baseUnit: 'kg',
      last: { unitPriceCents: 3_000_000_000, marketId: null, marketName: 'Feira', boughtAt: '2026-12-10T10:00:00Z', unit: 'g' },
      markets: [{ marketId: 'm1', marketName: 'Central', unitPriceCents: 899, boughtAt: '2026-12-01T10:00:00Z' }],
    });
    expect(mapPriceRow({ ...row, base_unit: 'tonelada' })).toBeNull();
    expect(mapPriceRow({ ...row, last: null })).toBeNull();
    expect(mapPriceRow({ ...row, last: { ...row.last, unit_price_cents: 2 ** 60 } })).toBeNull(); // além de 2^53
  });

  it('item_suggestions e colunas novas de lista/compra', () => {
    expect(mapSuggestion({ name: 'Café', unit: 'pacote', times: 3, last_bought_at: 'd' })).toEqual({ name: 'Café', unit: 'pacote', times: 3, lastBoughtAt: 'd' });
    expect(mapSuggestion({ name: '', unit: 'un' })).toBeNull();
    expect(mapList({ id: 'l', name: 'x', market_id: 'm' }).marketId).toBe('m');
    expect(mapPurchase({ id: 'p', market_id: null, market_name: 'Central' })).toMatchObject({ marketId: null, marketName: 'Central' });
  });
});
