import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListOp } from '../api-types';
import { FakeListsBackend } from '../../test/render';
import type { SendResult } from './backend';
import { emptySnapshot } from './ops';
import { CACHE_KEY, clearListsStorage, ListsStore, OFFLINE_FINALIZE, pendingInStorage, QUEUE_KEY } from './store';

const id = (n: number) => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const createList = (n = 1, name = 'Mercado'): ListOp => ({ op: 'list.create', id: id(n), name });

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

async function settle(store: ListsStore) {
  await store.flush();
  await Promise.resolve();
}

afterEach(() => {
  setOnline(true);
  vi.useRealTimers();
});

describe('fila offline', () => {
  it('aplica na hora, envia e relê o servidor', async () => {
    const backend = new FakeListsBackend();
    const store = new ListsStore('ana', backend);
    store.start();
    expect(store.mutate([createList()])).toEqual({ ok: true });
    expect(store.getState().view?.lists[0]?.name).toBe('Mercado'); // otimista
    await settle(store);
    expect(backend.sent).toEqual([[createList()]]);
    expect(store.getState().pending).toBe(0);
    expect(JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}').owner).toBe('ana');
    store.stop();
  });

  it('sem internet: guarda a fila no aparelho e envia quando a conexão volta', async () => {
    const backend = new FakeListsBackend();
    backend.offline = true;
    setOnline(false);
    const store = new ListsStore('ana', backend);
    store.start();
    store.mutate([createList()]);
    store.mutate([{ op: 'list.update', id: L, name: 'Feira' }]);
    await settle(store);
    expect(store.getState()).toMatchObject({ online: false, pending: 2 });
    expect(pendingInStorage()).toBe(2);
    expect(store.getState().view?.lists[0]?.name).toBe('Feira');

    // "recarregar a página" sem internet: cache + fila continuam
    const reopened = new ListsStore('ana', backend);
    expect(reopened.getState()).toMatchObject({ pending: 2 });
    expect(reopened.getState().view?.lists[0]?.name).toBe('Feira');

    backend.offline = false;
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(store.getState()).toMatchObject({ online: true, pending: 0 }));
    expect(backend.snapshot.lists[0]?.name).toBe('Feira');
    store.stop();
  });

  it('reenviar um lote que já tinha chegado não repete efeitos (ops idempotentes)', async () => {
    const backend = new FakeListsBackend();
    let first = true;
    const realSend = backend.send.bind(backend);
    backend.send = async (ops) => {
      const result = await realSend(ops);
      if (first) {
        first = false;
        return { kind: 'network' } as SendResult; // chegou, mas a resposta se perdeu
      }
      return result;
    };
    const store = new ListsStore('ana', backend);
    store.mutate([createList(), { op: 'item.create', id: id(2), listId: L, name: 'Arroz', quantity: 1, unit: 'un' }]);
    await settle(store);
    expect(store.getState().pending).toBe(2);
    await store.flush();
    expect(store.getState().pending).toBe(0);
    expect(backend.snapshot.lists).toHaveLength(1);
    expect(backend.snapshot.items).toHaveLength(1);
  });

  it('lote recusado: descarta só a op do opIndex, avisa e reenvia as outras', async () => {
    const backend = new FakeListsBackend();
    const store = new ListsStore('ana', backend);
    store.mutate([createList()]);
    await settle(store);
    // o servidor apagou a lista de vez por outro aparelho; o aparelho ainda não sabe
    backend.snapshot = emptySnapshot();
    backend.offline = true;
    store.mutate([{ op: 'list.update', id: L, name: 'Renomeada' }]);
    store.mutate([createList(2, 'Outra')]);
    await settle(store);
    backend.offline = false;
    await store.flush();
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['Outra']);
    expect(store.getState().pending).toBe(0);
    expect(store.getState().notices).toHaveLength(1);
    expect(store.getState().notices[0]?.text).toMatch(/não pôde ser salva/);
    store.dismissNotice(store.getState().notices[0]?.id ?? 0);
    expect(store.getState().notices).toHaveLength(0);
  });

  it('resposta fora do envelope: descarta o lote inteiro com aviso', async () => {
    const backend = new FakeListsBackend();
    backend.send = async () => ({ kind: 'failed', message: 'x' });
    const store = new ListsStore('ana', backend);
    store.mutate([createList()]);
    await settle(store);
    expect(store.getState().pending).toBe(0);
    expect(store.getState().notices[0]?.text).toMatch(/não pôde ser salva/);
  });

  it('recusa na hora o que o servidor recusaria (sem entrar na fila)', () => {
    const store = new ListsStore('ana', new FakeListsBackend());
    const result = store.mutate([{ op: 'item.update', id: id(9), checked: true }]);
    expect(result.ok).toBe(false);
    expect(store.getState().pending).toBe(0);
  });

  it('cache de outra conta é ignorado; sair apaga cache e fila', () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'bia', data: [createList()] }));
    const store = new ListsStore('ana', new FakeListsBackend());
    expect(store.getState().pending).toBe(0);
    localStorage.setItem(CACHE_KEY, '{}');
    clearListsStorage();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('sem conexão tenta de novo sozinho depois de um tempo', async () => {
    vi.useFakeTimers();
    const backend = new FakeListsBackend();
    backend.offline = true;
    const store = new ListsStore('ana', backend);
    store.mutate([createList()]);
    await vi.runOnlyPendingTimersAsync();
    expect(store.getState().pending).toBe(1);
    backend.offline = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(store.getState().pending).toBe(0);
    store.stop();
  });
});

describe('finalizar compra', () => {
  it('exige internet e pelo menos 1 item marcado', async () => {
    const backend = new FakeListsBackend();
    const store = new ListsStore('ana', backend);
    store.mutate([createList(), { op: 'item.create', id: id(2), listId: L, name: 'Arroz', quantity: 1, unit: 'un', priceCents: 500 }]);
    await settle(store);
    expect(await store.finalize(L, true)).toMatchObject({ ok: false, message: expect.stringMatching(/Marque pelo menos 1/) });
    store.mutate([{ op: 'item.update', id: id(2), checked: true }]);
    setOnline(false);
    expect(await store.finalize(L, true)).toEqual({ ok: false, message: OFFLINE_FINALIZE });
    setOnline(true);
    const done = await store.finalize(L, true);
    expect(done.ok).toBe(true);
    expect(backend.snapshot.purchases).toHaveLength(1);
    expect(store.getState().view?.purchases[0]?.totalCents).toBe(500);
    expect(store.getState().view?.items[0]).toMatchObject({ checked: false, priceCents: null });
  });
});
