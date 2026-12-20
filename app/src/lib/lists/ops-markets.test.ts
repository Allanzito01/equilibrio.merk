import { beforeEach, describe, expect, it } from 'vitest';
import { mockApplyListOps, mockCall, mockItemSuggestions, mockListsFetch, mockPriceSummary } from '../api-mock';
import type { ListOp, ListsSnapshot } from '../api-types';
import { ANA_ID, loadDb, resetMockDb, SAMPLE_LIST_ID, SAMPLE_MARKET_ID, setMockSessionUserId } from '../mock-store';
import { applyOps, emptySnapshot, MAX_MARKETS, MAX_ROWS_PER_BATCH, OpError } from './ops';

// Parte 3 (docs/plano-parte-3.md, docs/api.md "Mercados e preços"): ops market.*, marketId e os
// preços pagos gravados no finalizar — no aplicador puro e no modo simulado.

const NOW = '2026-12-20T12:00:00.000Z';
const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const M = id(1);
const M2 = id(2);
const L = id(10);
const P = id(20);

const run = (s: ListsSnapshot, ops: ListOp[], now = NOW) => applyOps(s, ops, { now, rowBudget: MAX_ROWS_PER_BATCH });

function errorOf(fn: () => unknown): OpError {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpError) return e;
  }
  throw new Error('esperava OpError');
}

function withList(): ListsSnapshot {
  return run({ ...emptySnapshot(), pricePoints: [] }, [
    { op: 'market.create', id: M, name: '  Mercado  Central ', note: '  Centro ' },
    { op: 'market.create', id: M2, name: 'Atacadão' },
    { op: 'list.create', id: L, name: 'Mês', marketId: M },
    { op: 'item.create', id: id(11), listId: L, name: 'Café Pilão', quantity: 2, unit: 'pacote', priceCents: 1890 },
    { op: 'item.create', id: id(12), listId: L, name: 'Tomate', quantity: 500, unit: 'g', priceCents: 1 },
    { op: 'item.create', id: id(13), listId: L, name: 'Sal', quantity: 1, unit: 'un' }, // sem preço
    { op: 'item.create', id: id(14), listId: L, name: '...', quantity: 1, unit: 'un', priceCents: 100 }, // sem chave
    { op: 'item.update', id: id(11), checked: true },
    { op: 'item.update', id: id(12), checked: true },
    { op: 'item.update', id: id(13), checked: true },
    { op: 'item.update', id: id(14), checked: true },
  ]);
}

describe('market.* (D1)', () => {
  it('cria com nome/observação limpos; repetir o id não muda nada; observação só de espaços vira null', () => {
    const s = withList();
    expect(s.markets[0]).toMatchObject({ name: 'Mercado Central', note: 'Centro', position: 0 });
    expect(s.markets[1]).toMatchObject({ note: null, position: 1 });
    expect(run(s, [{ op: 'market.create', id: M, name: 'Outro' }]).markets).toEqual(s.markets);
    const blank = run(s, [{ op: 'market.update', id: M, note: '   ' }]);
    expect(blank.markets[0]?.note).toBeNull();
  });

  it('nome 1–40 e observação até 80; campo desconhecido é recusado', () => {
    const s = emptySnapshot();
    expect(errorOf(() => run(s, [{ op: 'market.create', id: M, name: ' ' }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'market.create', id: M, name: 'x'.repeat(41) }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'market.create', id: M, name: 'ok', note: 'x'.repeat(81) }])).message).toBe('A observação pode ter até 80 caracteres.');
    expect(errorOf(() => run(s, [{ op: 'market.create', id: M, name: 'ok', cidade: 'x' } as never])).code).toBe('invalid_input');
  });

  it(`teto de ${MAX_MARKETS} mercados (limit_reached com a mensagem do banco); apagar libera a vaga`, () => {
    const ops: ListOp[] = Array.from({ length: MAX_MARKETS }, (_, i) => ({ op: 'market.create', id: id(100 + i), name: `M${i}` }));
    const full = run(emptySnapshot(), ops);
    const err = errorOf(() => run(full, [{ op: 'market.create', id: id(999), name: 'Mais um' }]));
    expect(err).toMatchObject({ code: 'limit_reached', message: 'Você chegou ao limite de 30 mercados.' });
    expect(run(full, [{ op: 'market.delete', id: id(100) }, { op: 'market.create', id: id(999), name: 'Mais um' }]).markets).toHaveLength(MAX_MARKETS);
  });

  it('update de mercado que não existe: not_found "Mercado não encontrado."', () => {
    expect(errorOf(() => run(emptySnapshot(), [{ op: 'market.update', id: M, name: 'x' }]))).toMatchObject({ code: 'not_found', message: 'Mercado não encontrado.' });
  });

  it('apagar é definitivo: lista, compra e preços ficam sem o mercado, o nome do retrato fica; conta 1 linha no orçamento', () => {
    const s = run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }]);
    const gone = run(s, [{ op: 'market.delete', id: M }]);
    expect(gone.markets.map((m) => m.id)).toEqual([M2]);
    expect(gone.lists[0]?.marketId).toBeNull();
    expect(gone.purchases[0]).toMatchObject({ marketId: null, marketName: 'Mercado Central' });
    expect(gone.pricePoints?.every((p) => p.marketId === null && p.marketName === 'Mercado Central')).toBe(true);
    // Apagar não existente: nada.
    expect(run(gone, [{ op: 'market.delete', id: M }])).toBe(gone);
    // Orçamento: 1 linha por market.delete (a FK de listas/compras/preços não conta).
    expect(applyOps(s, [{ op: 'market.delete', id: M }], { now: NOW, rowBudget: 1 }).markets).toHaveLength(1);
  });
});

describe('marketId na lista (D2)', () => {
  it('create/update aceitam marketId; null tira; inexistente → not_found', () => {
    const s = withList();
    expect(s.lists[0]?.marketId).toBe(M);
    expect(run(s, [{ op: 'list.update', id: L, marketId: M2 }]).lists[0]?.marketId).toBe(M2);
    expect(run(s, [{ op: 'list.update', id: L, marketId: null }]).lists[0]?.marketId).toBeNull();
    expect(errorOf(() => run(s, [{ op: 'list.update', id: L, marketId: id(77) }]))).toMatchObject({ code: 'not_found', message: 'Mercado não encontrado.' });
    expect(errorOf(() => run(s, [{ op: 'list.create', id: id(78), name: 'x', marketId: id(77) }])).code).toBe('not_found');
  });
});

describe('finalizar grava os preços pagos (D3)', () => {
  it('um preço por item marcado COM preço e com chave, no preço por unidade-base, com o mercado da lista', () => {
    const s = run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }]);
    expect(s.purchases[0]).toMatchObject({ marketId: M, marketName: 'Mercado Central' });
    expect(s.pricePoints?.map((p) => [p.nameKey, p.unit, p.baseUnit, p.unitPriceCents, p.marketId, p.boughtAt])).toEqual([
      ['cafe pilao', 'pacote', 'pacote', 1890, M, NOW],
      ['tomate', 'g', 'kg', 1000, M, NOW],
    ]);
  });

  it('marketId: ausente = o da lista; null = sem mercado; um id = esse só na compra', () => {
    const none = run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true, marketId: null }]);
    expect(none.purchases[0]).toMatchObject({ marketId: null, marketName: null });
    expect(none.pricePoints?.every((p) => p.marketId === null)).toBe(true);
    const other = run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true, marketId: M2 }]);
    expect(other.purchases[0]).toMatchObject({ marketId: M2, marketName: 'Atacadão' });
    expect(other.lists[0]?.marketId).toBe(M); // a lista não muda
    expect(errorOf(() => run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true, marketId: id(77) }])).code).toBe('not_found');
  });

  it('refinalizar o mesmo purchaseId não duplica; apagar a compra apaga os preços dela', () => {
    const s = run(withList(), [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }]);
    expect(run(s, [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }]).pricePoints).toHaveLength(2);
    expect(run(s, [{ op: 'purchase.delete', id: P }]).pricePoints).toEqual([]);
  });

  it('os preços pagos entram no orçamento de linhas do lote', () => {
    const s = withList();
    // compra (1) + 2 preços + 4 itens desmarcados/sem preço = 7 linhas
    expect(errorOf(() => applyOps(s, [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }], { now: NOW, rowBudget: 6 })).code).toBe('batch_too_large');
    expect(applyOps(s, [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }], { now: NOW, rowBudget: 7 }).pricePoints).toHaveLength(2);
  });
});

describe('modo simulado · Parte 3', () => {
  beforeEach(() => {
    resetMockDb();
    setMockSessionUserId(ANA_ID);
  });

  it('ana tem mercados, a lista de exemplo tem mercado e a leitura NÃO traz os preços pagos', () => {
    const read = mockListsFetch();
    if (!read.ok) throw new Error('falhou');
    expect(read.data.markets.map((m) => m.name)).toEqual(['Mercado Bom Preço', 'Atacadão da Vila', 'Hortifrúti São José']);
    expect(read.data.lists.find((l) => l.id === SAMPLE_LIST_ID)?.marketId).toBe(SAMPLE_MARKET_ID);
    expect('pricePoints' in read.data).toBe(false);
  });

  it('price_summary e item_suggestions seguem o contrato; entrada inválida = erro (o 400 do banco)', () => {
    const summary = mockPriceSummary(['pao frances', 'arroz 5 kg']);
    expect(summary.ok && summary.data.map((r) => `${r.nameKey}/${r.baseUnit}/${r.markets.length}`)).toEqual(['arroz 5 kg/pacote/2', 'pao frances/kg/3']);
    const suggestions = mockItemSuggestions('pa');
    expect(suggestions.ok && suggestions.data[0]).toMatchObject({ name: 'Pão francês', times: 3 });
    expect(mockPriceSummary(Array.from({ length: 301 }, (_, i) => `k${i}`)).ok).toBe(false);
    expect(mockItemSuggestions('').ok).toBe(false);
  });

  it('o admin ativo lê os preços das próprias listas; senha provisória lê [] e não grava (forbidden), como no banco (QA-36)', () => {
    setMockSessionUserId('00000000-0000-4000-8000-000000000001');
    const AL = id(600);
    const I = id(601);
    expect(
      mockApplyListOps([
        { op: 'list.create', id: AL, name: 'Do admin' },
        { op: 'item.create', id: I, listId: AL, name: 'Café', quantity: 1, unit: 'pacote', priceCents: 1890 },
        { op: 'item.update', id: I, checked: true },
        { op: 'list.finalize', id: AL, purchaseId: id(602), reuse: false },
      ]),
    ).toMatchObject({ ok: true });
    const summary = mockPriceSummary(['cafe']);
    expect(summary.ok && summary.data[0]?.last.unitPriceCents).toBe(1890);
    const mine = mockItemSuggestions('caf');
    expect(mine.ok && mine.data.map((s) => s.name)).toEqual(['Café']);

    setMockSessionUserId('00000000-0000-4000-8000-000000000005'); // senha provisória
    expect(mockItemSuggestions('a')).toEqual({ ok: true, data: [] });
    expect(mockPriceSummary(['arroz 5 kg'])).toEqual({ ok: true, data: [] });
    expect(mockApplyListOps([{ op: 'list.create', id: id(603), name: 'X' }])).toEqual({
      ok: false,
      error: { code: 'forbidden', message: 'Sua conta não pode alterar listas agora.', opIndex: null },
    });
  });

  it('position aceita a faixa do int4, como o banco (QA-36)', () => {
    const s = run(emptySnapshot(), [
      { op: 'market.create', id: id(700), name: 'Topo', position: 2_147_483_647 },
      { op: 'market.create', id: id(701), name: 'Fundo', position: -2_147_483_648 },
      { op: 'market.create', id: id(702), name: 'Depois do topo' },
    ]);
    expect(s.markets.map((m) => m.position)).toEqual([2_147_483_647, -2_147_483_648, 2_147_483_647]);
    expect(errorOf(() => run(emptySnapshot(), [{ op: 'market.create', id: id(703), name: 'X', position: 2_147_483_648 }])).code).toBe('invalid_input');
    expect(errorOf(() => run(emptySnapshot(), [{ op: 'market.create', id: id(704), name: 'X', position: -2_147_483_649 }])).code).toBe('invalid_input');
  });

  it('id de mercado de outra conta: forbidden; exportar traz mercados e preços sem a chave interna', async () => {
    const db = loadDb();
    db.lists['00000000-0000-4000-8000-000000000003'] = { ...emptySnapshot(), markets: [{ id: id(500), name: 'Dele', note: null, position: 0, createdAt: NOW, updatedAt: NOW }] };
    localStorage.setItem('equilibrio-merk-mock-db', JSON.stringify(db));
    expect(mockApplyListOps([{ op: 'market.create', id: id(500), name: 'Meu' }])).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const exported = await mockCall<Record<string, unknown>>('account', { action: 'export' });
    if (!exported.ok) throw new Error('falhou');
    const points = exported.data.pricePoints as Record<string, unknown>[];
    expect(Array.isArray(exported.data.markets)).toBe(true);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((p) => !('nameKey' in p) && 'unitPriceCents' in p && 'baseUnit' in p)).toBe(true);
  });
});
