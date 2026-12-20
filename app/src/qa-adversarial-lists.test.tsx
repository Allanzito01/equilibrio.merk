import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listPath, PATHS, purchasePath } from './lib/access';
import type { ListOp, ListsSnapshot } from './lib/api-types';
import { interpretRpc, supabaseListsBackend, type ListsBackend, type SendResult } from './lib/lists/backend';
import { applyOps, emptySnapshot } from './lib/lists/ops';
import { CACHE_KEY, ListsStore, QUEUE_KEY } from './lib/lists/store';
import { ANA, FakeBackend, FakeListsBackend, renderApp } from './test/render';

/*
 * Testes ADVERSARIAIS do front da Parte 2 (listas) — docs/reviews/p2.md.
 * `it.fails('[QA-xx] …')` = achado ABERTO: o corpo confere o comportamento ESPERADO e hoje
 * falha (o vitest conta como "passou"). Quando o achado for corrigido, o vitest acusa
 * "esperava falhar": troque `it.fails` por `it` para o teste passar a proteger.
 */

vi.mock('./lib/supabase', () => ({
  getSupabase: () => fakeSupabase,
  isSupabaseConfigured: () => true,
  readSupabaseConfig: () => null,
}));

/** PostgREST falso: devolve no máximo `maxRows` linhas por select, como o `max_rows` do config.toml. */
let fakeSupabase: unknown = null;
function postgrest(tables: Record<string, Record<string, unknown>[]>, maxRows: number) {
  return {
    from(table: string) {
      const all = [...(tables[table] ?? [])].sort((a, b) => String(a.id).localeCompare(String(b.id)));
      return {
        select: () => ({
          order: () => ({
            range: async (from: number, to: number) => ({
              data: all.slice(from, Math.min(to + 1, from + maxRows)),
              error: null,
              status: 200,
            }),
          }),
        }),
      };
    },
  };
}

const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-19T12:00:00.000Z';

const XSS = [
  '<img src=x onerror="window.__pwned=1">',
  '<script>window.__pwned=1</script>',
  '<svg onload="window.__pwned=1"></svg>',
  '<a href="javascript:window.__pwned=1">x</a>',
  '"><iframe src=javascript:alert(1)>',
] as const;

declare global {
  interface Window {
    __pwned?: number;
  }
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

afterEach(() => {
  setOnline(true);
  delete window.__pwned;
});

function expectNoInjectedMarkup() {
  expect(document.querySelector('img[src="x"], script, iframe, [onerror], [onload], a[href^="javascript"]')).toBeNull();
  expect(window.__pwned).toBeUndefined();
}

describe('ADV-L1 · XSS em nomes de lista, sublista, item e compra', () => {
  const L = id(1);
  const P = id(90);
  const ops: ListOp[] = [
    { op: 'list.create', id: L, name: XSS[0], limitCents: 1000 },
    { op: 'section.create', id: id(2), listId: L, name: XSS[1] },
    { op: 'item.create', id: id(3), listId: L, sectionId: id(2), name: XSS[2], quantity: 1, unit: 'un', priceCents: 100 },
    { op: 'item.create', id: id(4), listId: L, name: XSS[3], quantity: 1, unit: 'un', priceCents: 100 },
    { op: 'item.create', id: id(5), listId: L, name: XSS[4], quantity: 1, unit: 'un' },
    { op: 'item.update', id: id(3), checked: true },
    { op: 'list.finalize', id: L, purchaseId: P, reuse: true },
    { op: 'item.delete', id: id(5) },
    { op: 'list.create', id: id(6), name: XSS[4] },
    { op: 'list.delete', id: id(6) },
  ];
  const snapshot = (): ListsSnapshot => applyOps(emptySnapshot(), ops, { now: NOW });

  it.each([
    ['início (Minhas listas)', PATHS.home, XSS[0]],
    ['tela da lista', listPath(L), XSS[3]],
    ['lixeira', PATHS.trash, XSS[4]],
    ['histórico', PATHS.history, XSS[0]],
    ['detalhe da compra', purchasePath(P), XSS[2]],
  ])('%s mostra o HTML como texto', async (_name, path, visible) => {
    renderApp(path, { profile: ANA, lists: new FakeListsBackend(snapshot()) });
    expect((await screen.findAllByText(visible, { exact: false })).length).toBeGreaterThan(0);
    expectNoInjectedMarkup();
  });
});

describe('ADV-L2 · cache e fila offline não vazam entre contas no mesmo aparelho', () => {
  it('a conta B não vê nem envia o cache/fila deixados pela conta A', async () => {
    setOnline(false);
    const a = new ListsStore('ana', new FakeListsBackend());
    a.start();
    expect(a.mutate([{ op: 'list.create', id: id(10), name: 'Remédios da Ana' }])).toEqual({ ok: true });
    a.stop();
    expect(localStorage.getItem(QUEUE_KEY)).toContain('Remédios da Ana');

    setOnline(true);
    const serverB = new FakeListsBackend();
    const b = new ListsStore('bia', serverB);
    expect(b.getState().view).toBeNull();
    expect(b.getState().pending).toBe(0);
    b.start();
    await b.flush();
    await waitFor(() => expect(b.getState().view).not.toBeNull());
    expect(b.getState().view?.lists).toEqual([]);
    expect(serverB.sent.flat()).toEqual([]);
    b.stop();
  });

  it('[QA-20] sessão que termina sozinha (sem sessão ao abrir o app) também apaga o cache e a fila das listas', async () => {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ owner: 'ana', data: { lists: [{ name: 'Remédios da Ana' }] } }));
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [] }));
    renderApp(PATHS.home, { backend: new FakeBackend(null) }); // refresh revogado / conta excluída pelo admin
    await screen.findByRole('heading', { level: 1 });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  it('[QA-20] com alterações não enviadas: apaga o cache, guarda só a fila (até o mesmo usuário entrar) e avisa', async () => {
    // Decisão do líder (card 01a290e4): a fila pendente de uma sessão que só expirou fica no
    // aparelho; o ListsStore de OUTRA conta a apaga ao abrir (ver store.test.ts).
    localStorage.setItem(CACHE_KEY, JSON.stringify({ owner: 'ana', data: { lists: [{ name: 'Remédios da Ana' }] } }));
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [{ op: 'list.create' }] }));
    renderApp(PATHS.home, { backend: new FakeBackend(null) });
    await screen.findByRole('heading', { level: 1 });
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '{}').owner).toBe('ana');
    expect(await screen.findByText(/1 alteração das suas listas ainda não foi enviada/)).toBeInTheDocument();
  });
});

describe('ADV-L3 · leitura completa e fila offline sem perda', () => {
  it('[QA-16] lê TODAS as linhas mesmo com o max_rows do PostgREST (500) menor que a página do front (1000)', async () => {
    const L = id(20);
    const items = Array.from({ length: 1200 }, (_, n) => ({
      id: `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      list_id: L, section_id: null, name: `item ${n}`, quantity: '1.000', unit: 'un', price_cents: 100, checked: false,
      position: n, deleted_at: null, created_at: NOW, updated_at: NOW,
    }));
    fakeSupabase = postgrest(
      { shopping_lists: [{ id: L, name: 'Grande', limit_cents: null, position: 0, deleted_at: null, created_at: NOW, updated_at: NOW }], list_items: items },
      500,
    );
    const result = await supabaseListsBackend.fetchAll();
    expect(result.kind).toBe('ok');
    expect(result.kind === 'ok' && result.snapshot.items.length).toBe(1200);
  });

  it('[QA-17] erro do servidor que não é da op (401 JWT expirado, 500, timeout) não apaga as alterações feitas sem internet', async () => {
    let calls = 0;
    const server = new FakeListsBackend();
    const flaky: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      async send(ops): Promise<SendResult> {
        calls += 1;
        // 1ª tentativa: o PostgREST responde 401 "JWT expired" (o token venceu enquanto estava sem internet).
        if (calls === 1) return interpretRpc(null, { message: 'JWT expired' }, 401);
        return server.send(ops);
      },
    };
    const store = new ListsStore('ana', flaky);
    store.start();
    store.mutate([{ op: 'list.create', id: id(30), name: 'Feita sem internet' }]);
    await store.flush();
    await store.sync(); // nova tentativa (token renovado)
    store.stop();
    expect(server.snapshot.lists.map((l) => l.name)).toEqual(['Feita sem internet']);
  });

  it('[QA-17] resposta "internal" ou de lote inteiro (opIndex null) não descarta ops válidas da fila', async () => {
    let calls = 0;
    const server = new FakeListsBackend();
    const flaky: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      async send(ops): Promise<SendResult> {
        calls += 1;
        if (calls === 1) return interpretRpc({ ok: false, error: { code: 'internal', message: 'Não foi possível salvar agora. Tente de novo.', opIndex: null } }, null, 200);
        return server.send(ops);
      },
    };
    const store = new ListsStore('ana', flaky);
    store.start();
    store.mutate([{ op: 'list.create', id: id(31), name: 'A' }, { op: 'list.create', id: id(32), name: 'B' }]);
    await store.flush();
    await store.sync();
    store.stop();
    expect(server.snapshot.lists.map((l) => l.name)).toEqual(['A', 'B']);
  });
});
