import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

/*
 * Re-verificação v0.6.1 (docs/reviews/p2.md, "Re-verificação das correções"): as correções
 * de QA-17/QA-18 não podem criar laço infinito nem perder ops; achado novo QA-26.
 */
describe('ADV-L4 · re-verificação: sem laço e sem perda nos caminhos novos da fila', () => {
  /** Sublista com 300 itens no servidor falso (cada apagar/restaurar mexe em 301 linhas). */
  function bigSection(): { server: FakeListsBackend; S: string } {
    const L = id(40);
    const S = id(41);
    const ops: ListOp[] = [
      { op: 'list.create', id: L, name: 'Grande' },
      { op: 'section.create', id: S, listId: L, name: 'S' },
      ...Array.from({ length: 300 }, (_, n): ListOp => ({
        op: 'item.create', id: `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`, listId: L, sectionId: S,
        name: `i${n}`, quantity: 1, unit: 'un',
      })),
    ];
    const snap = applyOps(applyOps(emptySnapshot(), ops.slice(0, 200), { now: NOW }), ops.slice(200), { now: NOW });
    return { server: new FakeListsBackend(snap), S };
  }

  it('batch_too_large: 50 ops pesadas dividem o lote, TODAS chegam ao servidor e o número de chamadas é pequeno', async () => {
    const { server, S } = bigSection();
    const store = new ListsStore('ana', server);
    await store.refresh();
    server.offline = true; // enfileira sem enviar
    const toggles: ListOp[] = [];
    for (let i = 0; i < 25; i++) toggles.push({ op: 'section.delete', id: S }, { op: 'section.restore', id: S });
    for (const op of toggles) expect(store.mutate([op])).toEqual({ ok: true });
    await store.flush(); // termina o envio que falhou por rede
    server.offline = false;
    server.sent = [];
    await store.flush();
    expect(store.getState().pending).toBe(0);
    expect(store.getState().notices).toEqual([]); // nada descartado
    // Cada lote aceito tem no máximo 9 ops de 301 linhas (≤ 3000); as recusas reenviam o prefixo.
    const accepted = server.sent.filter((b) => b.length <= 9);
    expect(accepted.flat()).toHaveLength(50);
    expect(server.sent.length).toBeLessThan(20);
    expect(server.snapshot.sections.find((x) => x.id === S)?.deletedAt).toBeNull();
    store.stop();
  });

  it('batch_too_large com opIndex fora do lote (resposta incoerente) não apaga nada nem entra em laço', async () => {
    let calls = 0;
    const weird: ListsBackend = {
      fetchAll: async () => ({ kind: 'ok', snapshot: emptySnapshot() }),
      async send(ops) {
        calls += 1;
        return interpretRpc({ ok: false, error: { code: 'batch_too_large', message: 'x', opIndex: ops.length + 5 } }, null, 200);
      },
    };
    const store = new ListsStore('ana', weird);
    store.mutate([{ op: 'list.create', id: id(50), name: 'A' }]);
    await store.flush();
    await store.flush();
    store.stop();
    expect(calls).toBeLessThanOrEqual(3); // 1 do mutate + 1 por flush, sem repetir dentro do mesmo flush
    expect(store.getState().pending).toBe(1);
  });

  it('rate_limited (60 lotes/min): a fila fica, nada é descartado e vai quando o limite libera', async () => {
    let limited = true;
    let calls = 0;
    const server = new FakeListsBackend();
    const limiter: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      async send(ops) {
        calls += 1;
        if (limited) return interpretRpc({ ok: false, error: { code: 'rate_limited', message: 'Muitas alterações seguidas. Aguarde um minuto.', opIndex: null } }, null, 200);
        return server.send(ops);
      },
    };
    const store = new ListsStore('ana', limiter);
    for (let n = 0; n < 12; n++) store.mutate([{ op: 'list.create', id: id(60 + n), name: `L${n}` }]);
    await store.flush();
    const whileLimited = calls;
    expect(store.getState().pending).toBe(12);
    expect(store.getState().notices).toEqual([]);
    expect(whileLimited).toBeLessThanOrEqual(13); // no máximo 1 chamada por alteração: sem laço apertado
    limited = false;
    await store.sync();
    store.stop();
    expect(store.getState().pending).toBe(0);
    expect(server.snapshot.lists).toHaveLength(12);
  });

  it('401 para sempre com refresh "ok": no máximo 2 envios por flush e a fila fica (sem laço de refresh)', async () => {
    let sends = 0;
    let refreshes = 0;
    const broken: ListsBackend = {
      fetchAll: async () => ({ kind: 'ok', snapshot: emptySnapshot() }),
      async send() {
        sends += 1;
        return interpretRpc(null, { message: 'JWT expired' }, 401);
      },
      async refreshAuth() {
        refreshes += 1;
        return 'ok';
      },
    };
    const store = new ListsStore('ana', broken);
    store.mutate([{ op: 'list.create', id: id(80), name: 'A' }]);
    await store.flush();
    store.stop();
    expect(sends).toBe(2);
    expect(refreshes).toBe(1);
    expect(store.getState().pending).toBe(1);
  });

  it('[QA-26] uma op que o PostgREST recusa ANTES da RPC (400: \\u0000 no nome) não trava as outras alterações da fila', async () => {
    // O banco recusa \u0000 em jsonb (22P05) antes de a RPC rodar: a resposta é HTTP 400, fora do
    // envelope. Desde o QA-17 isso é "tentar de novo", e a mesma op volta no início de todo lote.
    const server = new FakeListsBackend();
    const postgrest400: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      async send(ops) {
        if (JSON.stringify(ops).includes('\\u0000')) {
          return interpretRpc(null, { code: '22P05', message: 'unsupported Unicode escape sequence' }, 400);
        }
        return server.send(ops);
      },
    };
    const store = new ListsStore('ana', postgrest400);
    store.mutate([{ op: 'list.create', id: id(90), name: 'Antes' }]);
    // O nome vai para a fila como foi digitado/colado (as telas só fazem trim()).
    expect(store.mutate([{ op: 'list.create', id: id(91), name: 'Colado\u0000do app' }])).toEqual({ ok: true });
    store.mutate([{ op: 'list.create', id: id(92), name: 'Depois' }]);
    for (let i = 0; i < 5; i++) await store.sync();
    store.stop();
    expect(server.snapshot.lists.map((l) => l.name)).toEqual(expect.arrayContaining(['Antes', 'Depois']));
  });
});

describe('ADV-L5 · re-verificação: fila guardada depois que a sessão acaba (QA-20)', () => {
  it('[QA-25] a fila guardada é da CONTA, não do nome de usuário: conta excluída e nome reusado não recebem a fila antiga', async () => {
    // A conta "ana" fica sem sessão com 1 alteração pendente (a fila fica, QA-20). O admin
    // exclui a conta; o username volta a ficar livre (profiles_username_key) e uma pessoa nova
    // se cadastra como "ana" no mesmo aparelho. O dono da fila é só o username.
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [{ op: 'list.create', id: id(95), name: 'Remédios da Ana' }] }));
    const newAccount = new FakeListsBackend();
    const store = new ListsStore('ana', newAccount);
    store.start();
    await store.flush();
    store.stop();
    expect(newAccount.sent.flat()).toEqual([]);
  });
});

describe('ADV-L6 · re-verificação: limite de 60 lotes/min × uso normal', () => {
  it('[QA-27] marcar 90 itens no mercado em 1 minuto (1,5 por segundo) não passa de 60 envios', async () => {
    // Cada mutate chama flush() na hora; só junta ops se um envio já estiver em andamento.
    // Com a resposta mais rápida que o intervalo entre toques, cada toque vira 1 lote.
    const L = id(96);
    const itemIds = Array.from({ length: 90 }, (_, n) => `73000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
    const server = new FakeListsBackend(
      applyOps(
        emptySnapshot(),
        [{ op: 'list.create', id: L, name: 'Mercado' }, ...itemIds.map((iid): ListOp => ({ op: 'item.create', id: iid, listId: L, sectionId: null, name: iid.slice(-3), quantity: 1, unit: 'un' }))],
        { now: NOW },
      ),
    );
    const store = new ListsStore('ana', server);
    await store.refresh();
    server.sent = [];
    for (const iid of itemIds) {
      store.mutate([{ op: 'item.update', id: iid, checked: true }]);
      await store.flush(); // a resposta chega antes do próximo toque
    }
    store.stop();
    expect(server.sent.length).toBeLessThanOrEqual(60);
  });
});

/*
 * Re-verificação final (v0.6.2): divisão em 400 (QA-26), dono = user.id com migração (QA-25)
 * e envio agrupado (QA-27). Achados novos: QA-28 e QA-29.
 */
describe('ADV-L7 · re-verificação final: divisão em 400, migração da chave e envio agrupado', () => {
  const U = 'f0000000-0000-4000-8000-000000000001';
  const L = id(97);
  /** Fila gravada por uma versão anterior (nome cru, sem a limpeza do QA-26). */
  function seedQueue(owner: string, ops: ListOp[], legacy = false) {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(legacy ? { owner, data: ops } : { v: 2, owner, data: ops }));
  }
  const items = (n: number, poisonAt: number[] = []): ListOp[] =>
    Array.from({ length: n }, (_, k): ListOp => ({
      op: 'item.create', id: `74000000-0000-4000-8000-${String(k).padStart(12, '0')}`, listId: L, sectionId: null,
      name: poisonAt.includes(k) ? `veneno\u0000${k}` : `i${k}`, quantity: 1, unit: 'un',
    }));
  /** PostgREST de verdade: \u0000 no corpo → 400 antes da RPC (22P05). */
  function postgrest(server: FakeListsBackend, calls: { n: number }): ListsBackend {
    return {
      fetchAll: () => server.fetchAll(),
      async send(ops) {
        calls.n += 1;
        if (JSON.stringify(ops).includes('\\u0000')) return interpretRpc(null, { code: '22P05', message: 'unsupported Unicode escape sequence' }, 400);
        return server.send(ops);
      },
    };
  }

  it.each([0, 24, 49])('400: com o veneno na posição %i de 50, só ele sai; as 49 válidas chegam, em poucas chamadas e sem laço', async (pos) => {
    const server = new FakeListsBackend(applyOps(emptySnapshot(), [{ op: 'list.create', id: L, name: 'Fila antiga' }], { now: NOW }));
    seedQueue(U, items(50, [pos]));
    const calls = { n: 0 };
    const store = new ListsStore({ userId: U, username: 'ana' }, postgrest(server, calls));
    await store.sync();
    store.stop();
    expect(store.getState().pending).toBe(0);
    expect(server.snapshot.items).toHaveLength(49);
    expect(server.snapshot.items.some((i) => i.name.startsWith('veneno'))).toBe(false);
    expect(store.getState().notices).toHaveLength(1);
    expect(calls.n).toBeLessThanOrEqual(20); // ~2·log2(50) + 2 (medido: 16 com o veneno no meio)
  });

  it('400: dois venenos no mesmo lote saem os dois; nenhuma op válida é descartada', async () => {
    const server = new FakeListsBackend(applyOps(emptySnapshot(), [{ op: 'list.create', id: L, name: 'Fila antiga' }], { now: NOW }));
    seedQueue(U, items(50, [3, 40]));
    const store = new ListsStore({ userId: U, username: 'ana' }, postgrest(server, { n: 0 }));
    await store.sync();
    store.stop();
    expect(server.snapshot.items).toHaveLength(48);
    expect(store.getState().notices).toHaveLength(2);
  });

  it.fails('[QA-28] o servidor responde 400 a TODO envio (erro dele, não da op): a fila não é esvaziada op por op', async () => {
    // Ex.: PostgREST/gateway mal configurado depois de um deploy. Cada op válida chega sozinha,
    // recebe 400 e é descartada como "inválida"; o laço segue até a fila acabar.
    seedQueue(U, items(10));
    let calls = 0;
    const broken: ListsBackend = {
      fetchAll: async () => ({ kind: 'ok', snapshot: emptySnapshot() }),
      async send() {
        calls += 1;
        return interpretRpc(null, { code: 'PGRST100', message: 'erro do servidor' }, 400);
      },
    };
    const store = new ListsStore({ userId: U, username: 'ana' }, broken);
    await store.sync();
    store.stop();
    expect({ pending: store.getState().pending, calls }).toEqual({ pending: 10, calls: expect.any(Number) });
  });

  it('migração da chave: só a do MESMO username vira do user.id; de outro username ou de outro id sai do aparelho', () => {
    seedQueue('ana', items(1), true);
    expect(new ListsStore({ userId: U, username: 'ana' }, new FakeListsBackend()).getState().pending).toBe(1);
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '{}')).toMatchObject({ v: 2, owner: U });

    seedQueue('bia', items(1), true);
    expect(new ListsStore({ userId: U, username: 'ana' }, new FakeListsBackend()).getState().pending).toBe(0);
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();

    seedQueue('f0000000-0000-4000-8000-000000000002', items(1));
    expect(new ListsStore({ userId: U, username: 'ana' }, new FakeListsBackend()).getState().pending).toBe(0);
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();

    // Cache e fila são julgados cada um por si: um cache antigo de outra pessoa não "puxa" a fila.
    localStorage.setItem(CACHE_KEY, JSON.stringify({ owner: 'bia', data: emptySnapshot() }));
    seedQueue(U, items(1));
    const s = new ListsStore({ userId: U, username: 'ana' }, new FakeListsBackend());
    expect(s.getState().pending).toBe(1);
    expect(localStorage.getItem(CACHE_KEY)).toBeNull();
  });

  it('envio agrupado: fechar a aba durante a espera não perde nada (a fila já está no aparelho) e vai ao abrir de novo', async () => {
    const server = new FakeListsBackend();
    const a = new ListsStore({ userId: U, username: 'ana' }, server);
    expect(a.mutate([{ op: 'list.create', id: id(98), name: 'Antes de fechar' }])).toEqual({ ok: true });
    a.stop(); // a aba fecha antes dos 700 ms
    expect(server.sent).toEqual([]);
    const b = new ListsStore({ userId: U, username: 'ana' }, server);
    await b.sync();
    b.stop();
    expect(server.snapshot.lists.map((l) => l.name)).toEqual(['Antes de fechar']);
  });

  it('envio agrupado: 90 toques em 60 s chegam TODOS, com no máximo 60 envios', async () => {
    vi.useFakeTimers();
    try {
      const ids = Array.from({ length: 90 }, (_, n) => `75000000-0000-4000-8000-${String(n).padStart(12, '0')}`);
      const server = new FakeListsBackend(
        applyOps(emptySnapshot(), [{ op: 'list.create', id: L, name: 'Mercado' }, ...ids.map((iid): ListOp => ({ op: 'item.create', id: iid, listId: L, sectionId: null, name: iid.slice(-3), quantity: 1, unit: 'un' }))], { now: NOW }),
      );
      const store = new ListsStore({ userId: U, username: 'ana' }, server);
      await store.refresh();
      server.sent = [];
      for (const iid of ids) {
        store.mutate([{ op: 'item.update', id: iid, checked: true }]);
        await vi.advanceTimersByTimeAsync(667);
      }
      await vi.advanceTimersByTimeAsync(5_000);
      store.stop();
      expect(store.getState().pending).toBe(0);
      expect(server.snapshot.items.filter((i) => i.checked)).toHaveLength(90);
      expect(server.sent.length).toBeLessThanOrEqual(60);
    } finally {
      vi.useRealTimers();
    }
  });

  it.fails('[QA-29] "Sair" logo depois de uma alteração, com internet: envia antes de apagar (não diz "sem internet" nem perde)', async () => {
    const lists = new FakeListsBackend();
    renderApp(PATHS.home, { profile: ANA, lists });
    await userEvent.type(await screen.findByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    // Menos de 700 ms depois (a alteração ainda está esperando o envio agrupado):
    const [sair] = screen.getAllByRole('button', { name: 'Sair' });
    expect(sair).toBeDefined();
    if (sair) await userEvent.click(sair);
    const confirm = screen.queryByRole('button', { name: 'Sair mesmo assim' });
    if (confirm) {
      expect(screen.queryByText(/sem internet/)).toBeNull(); // está online: o aviso não pode dizer isso
      await userEvent.click(confirm);
    }
    await waitFor(() => expect(lists.snapshot.lists.map((l) => l.name)).toEqual(['Feira']), { timeout: 2_000 });
  });
});
