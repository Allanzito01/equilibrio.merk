import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ListOp } from '../api-types';
import { FakeListsBackend } from '../../test/render';
import { interpretRpc, type SendResult } from './backend';
import { emptySnapshot } from './ops';
import { BATCH_SIZE, CACHE_KEY, clearListsStorage, ListsStore, OFFLINE_FINALIZE, pendingInStorage, QUEUE_KEY } from './store';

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

  it.each([
    ['resposta fora do envelope (500)', interpretRpc(null, { message: 'boom' }, 500)],
    ['403 do gateway', interpretRpc(null, { message: 'forbidden' }, 403)],
    ['408', interpretRpc(null, { message: 'timeout' }, 408)],
    ['429', interpretRpc(null, { message: 'too many' }, 429)],
    ['internal com opIndex', interpretRpc({ ok: false, error: { code: 'internal', message: 'x', opIndex: 0 } }, null, 200)],
    ['rate_limited', interpretRpc({ ok: false, error: { code: 'rate_limited', message: 'x', opIndex: null } }, null, 200)],
    ['forbidden sem opIndex', interpretRpc({ ok: false, error: { code: 'forbidden', message: 'x', opIndex: null } }, null, 200)],
    ['invalid_input sem opIndex', interpretRpc({ ok: false, error: { code: 'invalid_input', message: 'x', opIndex: null } }, null, 200)],
  ])('QA-17 · %s: mantém a fila, sem aviso de perda', async (_name, answer) => {
    expect(answer.kind).toBe('retry');
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    let calls = 0;
    backend.send = async (ops) => (++calls === 1 ? answer : real(ops));
    const store = new ListsStore('ana', backend);
    store.mutate([createList()]);
    await settle(store);
    expect(store.getState().pending).toBe(1);
    expect(store.getState().notices).toHaveLength(0);
    await store.sync();
    expect(store.getState().pending).toBe(0);
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['Mercado']);
    store.stop();
  });

  it('QA-17 · só descarta com código de op inválida E opIndex', () => {
    for (const code of ['invalid_input', 'not_found', 'limit_reached', 'nothing_checked', 'batch_too_large']) {
      expect(interpretRpc({ ok: false, error: { code, message: 'x', opIndex: 2 } }, null, 200)).toMatchObject({ kind: 'rejected', opIndex: 2 });
    }
    expect(interpretRpc(null, { message: 'JWT expired' }, 401)).toEqual({ kind: 'auth' });
    expect(interpretRpc(null, null, 0)).toEqual({ kind: 'network' });
  });

  it('QA-17 · 401: renova a sessão e reenvia o mesmo lote', async () => {
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    let calls = 0;
    backend.send = async (ops) => (++calls === 1 ? { kind: 'auth' } : real(ops));
    const refreshAuth = vi.fn(async () => 'ok' as const);
    const store = new ListsStore('ana', Object.assign(backend, { refreshAuth }));
    store.mutate([createList()]);
    await settle(store);
    expect(refreshAuth).toHaveBeenCalledTimes(1);
    expect(store.getState().pending).toBe(0);
    expect(backend.snapshot.lists).toHaveLength(1);
  });

  it('QA-17 · 401 e a sessão acabou de vez: avisa o app e guarda a fila', async () => {
    const backend = new FakeListsBackend();
    backend.send = async () => ({ kind: 'auth' });
    const store = new ListsStore('ana', Object.assign(backend, { refreshAuth: async () => 'ended' as const }));
    const ended = vi.fn();
    store.setSessionEndedHandler(ended);
    store.mutate([createList()]);
    await settle(store);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(store.getState().pending).toBe(1);
    expect(pendingInStorage()).toBe(1);
  });

  it('QA-17 · espera 5 s, 15 s, 60 s e depois 5 min; após 10 falhas mostra o aviso sem apagar nada', async () => {
    vi.useFakeTimers();
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    let failing = true;
    backend.send = async (ops) => (failing ? interpretRpc(null, { message: 'x' }, 503) : real(ops));
    const store = new ListsStore('ana', backend);
    store.start();
    await vi.advanceTimersByTimeAsync(0);
    store.mutate([createList()]);
    await vi.advanceTimersByTimeAsync(0);
    let tries = 1;
    const count = vi.spyOn(backend, 'send');
    for (const wait of [5_000, 15_000, 60_000, 300_000, 300_000]) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(count).toHaveBeenCalledTimes(tries - 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(count).toHaveBeenCalledTimes(tries);
      tries += 1;
    }
    expect(store.getState().stuck).toBe(false); // 6 falhas
    await vi.advanceTimersByTimeAsync(4 * 300_000);
    expect(store.getState().stuck).toBe(true); // 10 falhas
    expect(store.getState().pending).toBe(1);
    expect(store.getState().notices).toHaveLength(0);
    failing = false;
    window.dispatchEvent(new Event('online')); // volta a conexão: tenta já
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().pending).toBe(0);
    expect(store.getState().stuck).toBe(false);
    store.stop();
  });

  it('envia em lotes de até 50 ops', async () => {
    const backend = new FakeListsBackend();
    backend.offline = true;
    const store = new ListsStore('ana', backend);
    store.mutate(Array.from({ length: 45 }, (_, n) => createList(n + 1, `L${n}`)));
    store.mutate(Array.from({ length: 45 }, (_, n) => ({ op: 'list.update', id: id(n + 1), name: `M${n}` }) as ListOp));
    await settle(store);
    backend.offline = false;
    await store.flush();
    expect(backend.sent.map((b) => b.length)).toEqual([BATCH_SIZE, 40]);
    expect(store.getState().pending).toBe(0);
  });

  it('QA-18 · batch_too_large com opIndex k > 0: manda ops[0..k-1] e continua da op k, sem apagar nenhuma', async () => {
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    backend.send = async (ops) =>
      ops.length > 2 ? interpretRpc({ ok: false, error: { code: 'batch_too_large', message: 'Alterações demais de uma vez.', opIndex: 2 } }, null, 200) : real(ops);
    backend.offline = true;
    const store = new ListsStore('ana', backend);
    store.mutate([createList(1, 'A'), createList(2, 'B'), createList(3, 'C'), createList(4, 'D'), createList(5, 'E')]);
    await settle(store);
    backend.offline = false;
    await store.flush();
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['A', 'B', 'C', 'D', 'E']);
    expect(store.getState().notices).toHaveLength(0);
  });

  it('QA-18 · batch_too_large com opIndex 0 (uma op sozinha estoura): descarta só ela, com aviso', async () => {
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    backend.send = async (ops) =>
      (ops[0] as { name?: string } | undefined)?.name === 'Pesada'
        ? interpretRpc({ ok: false, error: { code: 'batch_too_large', message: 'Alterações demais de uma vez.', opIndex: 0 } }, null, 200)
        : real(ops);
    backend.offline = true;
    const store = new ListsStore('ana', backend);
    store.mutate([createList(1, 'Pesada'), createList(2, 'Leve')]);
    await settle(store);
    backend.offline = false;
    await store.flush();
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['Leve']);
    expect(store.getState().notices).toHaveLength(1);
  });

  it('limit_reached é teto: descarta a op do opIndex com aviso e envia as outras', async () => {
    const backend = new FakeListsBackend();
    const real = backend.send.bind(backend);
    backend.send = async (ops) => {
      const k = ops.findIndex((op) => (op as { name?: string }).name === 'Demais');
      return k >= 0 ? interpretRpc({ ok: false, error: { code: 'limit_reached', message: 'Você chegou a 100 listas.', opIndex: k } }, null, 200) : real(ops);
    };
    backend.offline = true;
    const store = new ListsStore('ana', backend);
    store.mutate([createList(1, 'A'), createList(2, 'Demais'), createList(3, 'C')]);
    await settle(store);
    backend.offline = false;
    await store.flush();
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['A', 'C']);
    expect(store.getState().notices[0]?.text).toMatch(/100 listas/);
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
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().pending).toBe(1);
    backend.offline = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.getState().pending).toBe(0);
    store.stop();
  });
});

describe('QA-20 · sessão que acaba sozinha', () => {
  it('apaga o cache; a fila só fica se tiver pendências', () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ owner: 'ana', data: emptySnapshot() }));
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [] }));
    clearListsStorage({ keepPending: true });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();

    localStorage.setItem(CACHE_KEY, JSON.stringify({ owner: 'ana', data: emptySnapshot() }));
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [createList()] }));
    clearListsStorage({ keepPending: true });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    expect(pendingInStorage()).toBe(1);
  });

  it('o mesmo usuário entra: a fila guardada é enviada; outra conta: é apagada', async () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [createList(1, 'Guardada')] }));
    const bia = new ListsStore('bia', new FakeListsBackend());
    expect(bia.getState().pending).toBe(0);
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull(); // de outro dono: sai do aparelho

    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [createList(1, 'Guardada')] }));
    const backend = new FakeListsBackend();
    const ana = new ListsStore('ana', backend);
    expect(ana.getState().pending).toBe(1);
    ana.start();
    await settle(ana);
    expect(backend.snapshot.lists.map((l) => l.name)).toEqual(['Guardada']);
    ana.stop();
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

  it('QA-22 · resposta perdida: tentar de novo reusa o mesmo purchaseId (não grava outra compra)', async () => {
    const backend = new FakeListsBackend();
    const store = new ListsStore('ana', backend);
    store.mutate([
      createList(),
      { op: 'item.create', id: id(2), listId: L, name: 'Arroz', quantity: 1, unit: 'un', priceCents: 500 },
      { op: 'item.update', id: id(2), checked: true },
    ]);
    await settle(store);
    const real = backend.send.bind(backend);
    let lose = true;
    backend.send = async (ops) => {
      const result = await real(ops);
      if (lose) {
        lose = false;
        return { kind: 'network' }; // gravou, mas a resposta não chegou
      }
      return result;
    };
    expect(await store.finalize(L, true)).toEqual({ ok: false, message: OFFLINE_FINALIZE });
    const again = await store.finalize(L, true);
    expect(again.ok).toBe(true);
    expect(backend.snapshot.purchases).toHaveLength(1);
    const ids = backend.sent.flat().filter((op) => op.op === 'list.finalize').map((op) => (op as { purchaseId: string }).purchaseId);
    expect(new Set(ids).size).toBe(1);
    expect(again.ok && again.purchaseId).toBe(ids[0]);
  });
});
