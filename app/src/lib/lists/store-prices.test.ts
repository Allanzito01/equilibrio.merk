import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ListsSnapshot } from '../api-types';
import { FakeListsBackend } from '../../test/render';
import { applyOps, emptySnapshot } from './ops';
import { CACHE_KEY, clearListsStorage, ListsStore, PRICES_KEY } from './store';

// Parte 3: resumo de preços em cache por lista (da mesma conta), sugestões e finalizar com mercado.

const id = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const M = id(1);
const M2 = id(2);
const L = id(10);
const NOW = '2026-12-20T12:00:00.000Z';

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

/** Servidor com um mercado, uma lista e uma compra já finalizada (preço pago de "Café"). */
function server(): ListsSnapshot {
  return applyOps({ ...emptySnapshot(), pricePoints: [] }, [
    { op: 'market.create', id: M, name: 'Central' },
    { op: 'market.create', id: M2, name: 'Atacadão' },
    { op: 'list.create', id: L, name: 'Mês', marketId: M },
    { op: 'item.create', id: id(11), listId: L, name: 'Café', quantity: 1, unit: 'pacote', priceCents: 1890 },
    { op: 'item.update', id: id(11), checked: true },
    { op: 'list.finalize', id: L, purchaseId: id(20), reuse: true },
  ], { now: NOW });
}

beforeEach(() => localStorage.clear());
afterEach(() => setOnline(true));

describe('resumo de preços (cache por lista)', () => {
  it('busca, guarda no aparelho com o dono e, ao reabrir sem internet, usa o cache marcado como antigo', async () => {
    const backend = new FakeListsBackend(server());
    const store = new ListsStore('ana-id', backend);
    await store.loadPrices(L, ['cafe']);
    const entry = store.getState().prices[L];
    expect(entry?.fresh).toBe(true);
    expect(entry?.rows[0]).toMatchObject({ nameKey: 'cafe', last: { unitPriceCents: 1890, marketName: 'Central' } });
    expect(JSON.parse(localStorage.getItem(PRICES_KEY) ?? '{}')).toMatchObject({ v: 2, owner: 'ana-id' });

    setOnline(false);
    const reopened = new ListsStore('ana-id', backend);
    expect(reopened.getState().prices[L]).toMatchObject({ fresh: false, at: entry?.at });
    await reopened.loadPrices(L, ['cafe']); // sem internet: nem chama
    expect(backend.summaryCalls).toHaveLength(1);
    expect(reopened.getState().prices[L]?.fresh).toBe(false);
  });

  it('falha de leitura (HTTP 400/22023 ou 5xx) mantém o cache e não quebra', async () => {
    const backend = new FakeListsBackend(server());
    const store = new ListsStore('ana-id', backend);
    await store.loadPrices(L, ['cafe']);
    backend.readsFail = true;
    await store.loadPrices(L, ['cafe', 'leite']);
    expect(store.getState().prices[L]?.rows).toHaveLength(1);
  });

  it('manda no máximo 300 chaves, sem repetir', async () => {
    const backend = new FakeListsBackend(server());
    const store = new ListsStore('ana-id', backend);
    await store.loadPrices(L, [...Array.from({ length: 320 }, (_, i) => `k${i}`), 'k1']);
    expect(backend.summaryCalls[0]).toHaveLength(300);
  });

  it('outra conta no aparelho e sair da conta apagam o cache de preços', async () => {
    const backend = new FakeListsBackend(server());
    await new ListsStore('ana-id', backend).loadPrices(L, ['cafe']);
    expect(localStorage.getItem(PRICES_KEY)).not.toBeNull();
    const other = new ListsStore('bia-id', backend);
    expect(other.getState().prices).toEqual({});
    expect(localStorage.getItem(PRICES_KEY)).toBeNull();

    await new ListsStore('ana-id', backend).loadPrices(L, ['cafe']);
    clearListsStorage({ keepPending: true });
    expect(localStorage.getItem(PRICES_KEY)).toBeNull();
  });

  it('cache de listas salvo antes da Parte 3 (sem mercados) continua abrindo', () => {
    const { markets: _m, ...old } = emptySnapshot();
    localStorage.setItem(CACHE_KEY, JSON.stringify({ v: 2, owner: 'ana-id', data: old }));
    const store = new ListsStore('ana-id', new FakeListsBackend());
    expect(store.getState().view?.markets).toEqual([]);
  });
});

describe('sugestões (D7)', () => {
  it('com internet devolve até 8; sem internet, com falha ou texto inválido: nenhuma', async () => {
    const backend = new FakeListsBackend(server());
    const store = new ListsStore('ana-id', backend);
    expect(await store.suggest('ca')).toEqual([{ name: 'Café', unit: 'pacote', times: 1, lastBoughtAt: NOW }]);
    expect(await store.suggest('   ')).toEqual([]);
    expect(await store.suggest('x'.repeat(41))).toEqual([]);
    backend.readsFail = true;
    expect(await store.suggest('ca')).toEqual([]);
    backend.readsFail = false;
    setOnline(false);
    expect(await store.suggest('ca')).toEqual([]);
    expect(backend.suggestCalls).toEqual(['ca', 'ca']);
  });
});

describe('finalizar com mercado (D2)', () => {
  it('sem escolha usa o da lista; null = sem mercado; um id = esse', async () => {
    const backend = new FakeListsBackend(server());
    const store = new ListsStore('ana-id', backend);
    await store.refresh();
    store.mutate([{ op: 'item.update', id: id(11), checked: true }]);
    expect(await store.finalize(L, true, M2)).toMatchObject({ ok: true });
    expect(backend.sent.at(-1)?.[0]).toMatchObject({ op: 'list.finalize', marketId: M2 });
    expect(backend.snapshot.purchases.find((p) => p.marketId === M2)?.marketName).toBe('Atacadão');

    store.mutate([{ op: 'item.update', id: id(11), checked: true }]);
    await store.finalize(L, true);
    expect(backend.sent.at(-1)?.[0]).not.toHaveProperty('marketId');

    store.mutate([{ op: 'item.update', id: id(11), checked: true }]);
    await store.finalize(L, true, null);
    expect(backend.sent.at(-1)?.[0]).toMatchObject({ marketId: null });
  });
});
