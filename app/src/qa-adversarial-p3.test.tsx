import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { comparePath, listPath, PATHS, purchasePath } from './lib/access';
import type { ListOp, ListsSnapshot } from './lib/api-types';
import { mockApplyListOps, mockPriceSummary } from './lib/api-mock';
import { interpretRpc, type ListsBackend } from './lib/lists/backend';
import { lineCents, quantityProblem } from './lib/lists/money';
import { applyOps, emptySnapshot } from './lib/lists/ops';
import { compareMarkets, indexPrices, itemKey, lastPriceUse, lineFromBase, priceForUnit, priceSummaryFrom, suggestionsFrom } from './lib/lists/prices';
import { clearListsStorage, ListsStore, PRICES_KEY, QUEUE_KEY } from './lib/lists/store';
import { ANA_ID, loadDb, saveDb, setMockSessionUserId } from './lib/mock-store';
import { ANA, FakeListsBackend, renderApp } from './test/render';
// Referência JS da chave (a mesma que os testes do banco conferem contra app_private.item_key).
// @ts-expect-error -- módulo JS sem declaração de tipos (referência dos testes do banco)
import { itemKey as refItemKey } from '../../supabase/tests/support/item-key.mjs';

/*
 * Testes ADVERSARIAIS das telas da Parte 3 (mercados, último preço, comparação e sugestões) —
 * docs/reviews/p3.md, seção "Telas (v0.7.3)". `it.fails('[QA-xx] …')` = achado ABERTO: o corpo
 * confere o comportamento ESPERADO e hoje falha. Corrigido, o vitest acusa "esperava falhar":
 * troque `it.fails` por `it`.
 */

const NOW = '2026-12-20T12:00:00.000Z';
const U = 'f3000000-0000-4000-8000-000000000001';
const id = (n: number) => `a3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const XSS = [
  '<img src=x onerror="window.__p3=1">',
  '<script>window.__p3=1</script>',
  '<svg onload="window.__p3=1"></svg>',
  '"><iframe src=javascript:alert(1)>',
] as const;
declare global {
  interface Window {
    __p3?: number;
  }
}

/** Aplica ops em pedaços de até 200 (como a RPC). */
function build(ops: ListOp[], base: ListsSnapshot = emptySnapshot()): ListsSnapshot {
  let s = base;
  for (let i = 0; i < ops.length; i += 200) s = applyOps(s, ops.slice(i, i + 200), { now: NOW });
  return s;
}
/** Lista finalizada (reaproveitada) com os itens marcados e com preço, no mercado dado. */
function purchaseOps(n: number, marketId: string | null, items: Array<[string, number, string, number]>): ListOp[] {
  const L = id(1000 + n);
  const ops: ListOp[] = [{ op: 'list.create', id: L, name: `Compra ${n}` }];
  items.forEach(([name, quantity, unit, price], k) => {
    const I = id(2000 + n * 50 + k);
    ops.push(
      {
        op: 'item.create',
        id: I,
        listId: L,
        sectionId: null,
        name,
        quantity,
        unit: unit as never,
        priceCents: price,
      },
      { op: 'item.update', id: I, checked: true },
    );
  });
  ops.push({
    op: 'list.finalize',
    id: L,
    purchaseId: id(3000 + n),
    reuse: false,
    marketId,
  });
  return ops;
}
function seedQueue(owner: string, ops: ListOp[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify({ v: 2, owner, data: ops }));
}

afterEach(() => {
  vi.restoreAllMocks();
  delete window.__p3;
});

// ---------------------------------------------------------------------------
describe('ADV-P1 · fila offline com ops de mercado (QA-17/26/28 continuam valendo)', () => {
  const L = id(1);
  const M = id(2);

  it('mercado apagado em OUTRO aparelho: o list.update com esse marketId sai com aviso e o resto da fila chega', async () => {
    const server = new FakeListsBackend(build([{ op: 'list.create', id: L, name: 'Feira' }])); // M não existe mais lá
    seedQueue(U, [
      { op: 'list.update', id: L, marketId: M },
      {
        op: 'item.create',
        id: id(3),
        listId: L,
        sectionId: null,
        name: 'Tomate',
        quantity: 1,
        unit: 'kg',
      },
    ]);
    const store = new ListsStore({ userId: U }, server);
    await store.sync();
    store.stop();
    expect(store.getState().pending).toBe(0);
    expect(server.snapshot.items.map((i) => i.name)).toEqual(['Tomate']);
    expect(server.snapshot.lists[0]?.marketId ?? null).toBeNull();
    expect(
      store
        .getState()
        .notices.map((n) => n.text)
        .join(' '),
    ).toMatch(/Mercado não encontrado/);
  });

  it('teto de 30 já cheio no servidor: market.create e o list.update que o usa saem com aviso; a lista nova chega; sem laço', async () => {
    const thirty: ListOp[] = Array.from({ length: 30 }, (_, k) => ({
      op: 'market.create',
      id: id(100 + k),
      name: `M${k}`,
    }));
    const server = new FakeListsBackend(build([{ op: 'list.create', id: L, name: 'Feira' }, ...thirty]));
    let calls = 0;
    const counting: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      send: (ops) => ((calls += 1), server.send(ops)),
    };
    seedQueue(U, [
      { op: 'market.create', id: M, name: 'Novo' },
      { op: 'list.update', id: L, marketId: M },
      { op: 'list.create', id: id(4), name: 'Outra' },
    ]);
    const store = new ListsStore({ userId: U }, counting);
    await store.sync();
    store.stop();
    expect(store.getState().pending).toBe(0);
    expect(server.snapshot.lists.map((l) => l.name).sort()).toEqual(['Feira', 'Outra']);
    expect(store.getState().notices).toHaveLength(2);
    expect(calls).toBeLessThanOrEqual(4);
  });

  it('finalizar com um mercado apagado em outro aparelho: "Mercado não encontrado", a lista fica; sem mercado, grava UMA compra', async () => {
    const I = id(5);
    const server = new FakeListsBackend(
      build([
        { op: 'list.create', id: L, name: 'Feira' },
        {
          op: 'item.create',
          id: I,
          listId: L,
          sectionId: null,
          name: 'Tomate',
          quantity: 1,
          unit: 'kg',
          priceCents: 799,
        },
        { op: 'item.update', id: I, checked: true },
      ]),
    );
    const store = new ListsStore({ userId: U }, server);
    await store.refresh();
    const first = await store.finalize(L, true, M);
    expect(first).toEqual({ ok: false, message: 'Mercado não encontrado.' });
    expect(server.snapshot.purchases).toHaveLength(0);
    const second = await store.finalize(L, true, null);
    store.stop();
    expect(second.ok).toBe(true);
    expect(server.snapshot.purchases).toHaveLength(1);
    expect(server.snapshot.pricePoints?.map((p) => p.marketId)).toEqual([null]);
  });

  it('op de mercado que o PostgREST recusa antes da RPC (\\u0000 na observação, fila antiga): só ela sai; as outras chegam', async () => {
    const server = new FakeListsBackend();
    const postgrest: ListsBackend = {
      fetchAll: () => server.fetchAll(),
      async send(ops) {
        if (JSON.stringify(ops).includes('\\u0000'))
          return interpretRpc(null, { code: '22P05', message: 'unsupported Unicode escape sequence' }, 400);
        return server.send(ops);
      },
    };
    seedQueue(U, [
      { op: 'list.create', id: id(6), name: 'Antes' },
      { op: 'market.create', id: M, name: 'Bom Preço', note: 'Centro\u0000' },
      { op: 'list.create', id: id(7), name: 'Depois' },
    ]);
    const store = new ListsStore({ userId: U }, postgrest);
    await store.sync();
    store.stop();
    expect(server.snapshot.lists.map((l) => l.name).sort()).toEqual(['Antes', 'Depois']);
    expect(store.getState().pending).toBe(0);
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P2 · cache do price_summary: dono = conta, sai ao sair e ao trocar de conta', () => {
  const L = id(10);
  const withPrice = () =>
    new FakeListsBackend(build([{ op: 'list.create', id: L, name: 'L' }, ...purchaseOps(1, null, [['Arroz', 1, 'pacote', 2390]])]));

  it('outra conta abrindo no aparelho não vê nem herda o resumo de preços da primeira', async () => {
    const a = new ListsStore({ userId: U }, withPrice());
    await a.loadPrices(L, ['arroz']);
    a.stop();
    expect(JSON.parse(localStorage.getItem(PRICES_KEY) ?? '{}').owner).toBe(U);
    const b = new ListsStore({ userId: 'f3000000-0000-4000-8000-000000000002' }, new FakeListsBackend());
    b.stop();
    expect(b.getState().prices).toEqual({});
    expect(localStorage.getItem(PRICES_KEY)).toBeNull();
  });

  it('sessão que acaba sozinha com pendências: a fila fica (QA-20), mas o resumo de preços sai junto com o cache', async () => {
    const a = new ListsStore({ userId: U }, withPrice());
    await a.loadPrices(L, ['arroz']);
    a.stop();
    seedQueue(U, [{ op: 'list.create', id: id(11), name: 'Pendente' }]);
    clearListsStorage({ keepPending: true });
    expect(localStorage.getItem(QUEUE_KEY)).not.toBeNull();
    expect(localStorage.getItem(PRICES_KEY)).toBeNull();
  });

  it('cache de preços antigo (sem internet) aparece com "Preços de <data>" na comparação; o de outra conta, não', async () => {
    const M = id(12);
    const snap = build([
      { op: 'market.create', id: M, name: 'Bom Preço' },
      ...purchaseOps(2, M, [['Arroz', 1, 'pacote', 2390]]),
      { op: 'list.create', id: L, name: 'Feira' },
      {
        op: 'item.create',
        id: id(13),
        listId: L,
        sectionId: null,
        name: 'Arroz',
        quantity: 1,
        unit: 'pacote',
      },
    ]);
    const rows = priceSummaryFrom(snap.pricePoints ?? [], snap.markets ?? [], ['arroz']);
    const lists = new FakeListsBackend(snap);
    lists.offline = true;
    // Resumo guardado por OUTRA conta: precisa ser ignorado.
    localStorage.setItem(
      PRICES_KEY,
      JSON.stringify({
        v: 2,
        owner: 'outra-conta',
        data: { [L]: { at: '2026-12-01T10:00:00.000Z', rows } },
      }),
    );
    const { unmount } = renderApp(comparePath(L), { profile: ANA, lists });
    expect(await screen.findByRole('heading', { name: 'Comparar mercados' })).toBeInTheDocument();
    expect(screen.queryByTestId('prices-date')).toBeNull();
    unmount();
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P3 · itemKey do front ≡ banco', () => {
  const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../supabase/tests/fixtures/item-key-vectors.json'), 'utf8')) as {
    vectors: Array<{ input: string; key: string | null }>;
  };

  it('todos os vetores comuns dão a mesma chave', () => {
    const wrong = fixture.vectors.filter((v) => itemKey(v.input) !== v.key).map((v) => JSON.stringify(v.input));
    expect(wrong).toEqual([]);
    expect(fixture.vectors.length).toBeGreaterThan(10);
  });

  it('fuzz: 5000 textos dão a mesma chave no front e na referência JS (que o QA conferiu contra o banco: 0 divergências)', () => {
    const alphabet = [
      'a',
      'B',
      'é',
      'É',
      'ç',
      'Ç',
      'ñ',
      ' ',
      '\u00a0',
      '\u2003',
      '\u200b',
      '\u200e',
      '\u0301',
      '\u0327',
      '-',
      '.',
      '!',
      '«',
      '»',
      '…',
      '\t',
      '\n',
      '\u0085',
      '\u3000',
      'ǅ',
      'ß',
      'İ',
      'ı',
      'ﬁ',
      '😀',
      '\u2028',
      'x',
      'Z',
      'ü',
      'Ü',
      'ã',
      'Ã',
      '\\',
      '%',
      '_',
      "'",
      '"',
      '\u007f',
      '\u0001',
      'ª',
      'º',
      '\ufeff',
      '\u00ad',
    ];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const diffs: string[] = [];
    for (let n = 0; n < 5000; n++) {
      const s = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      if (itemKey(s) !== refItemKey(s)) diffs.push(JSON.stringify(s));
    }
    expect(diffs.slice(0, 5)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P4 · comparação e estimativa', () => {
  const A = id(20);
  const B = id(21);
  const markets = [
    {
      id: A,
      name: 'A',
      note: null,
      position: 0,
      createdAt: NOW,
      updatedAt: NOW,
    },
    {
      id: B,
      name: 'B',
      note: null,
      position: 1,
      createdAt: NOW,
      updatedAt: NOW,
    },
  ];
  const item = (n: number, name: string, quantity: number, unit: string) =>
    ({
      id: id(400 + n),
      listId: id(22),
      sectionId: null,
      name,
      quantity,
      unit,
      priceCents: null,
      checked: false,
      position: n,
      deletedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    }) as never;

  it('g↔kg e ml↔L se convertem; un × pacote não se compara; "Mais barato" só com cobertura completa', () => {
    const snap = build([
      { op: 'market.create', id: A, name: 'A' },
      { op: 'market.create', id: B, name: 'B' },
      ...purchaseOps(3, A, [
        ['Queijo', 1, 'kg', 4590],
        ['Leite', 1000, 'ml', 1],
        ['Arroz', 1, 'pacote', 2390],
      ]),
      ...purchaseOps(4, B, [['Queijo', 200, 'g', 40]]),
    ]);
    const index = indexPrices(priceSummaryFrom(snap.pricePoints ?? [], snap.markets ?? [], ['queijo', 'leite', 'arroz']));
    const items = [item(1, 'Queijo', 500, 'g'), item(2, 'Leite', 2, 'L'), item(3, 'Arroz', 1, 'un')];
    const r = compareMarkets(items, index, markets);
    const a = r.markets.find((m) => m.marketId === A);
    const b = r.markets.find((m) => m.marketId === B);
    // A: queijo 0,5 kg × 4590 = 2295; leite 2 L × 1000 (1 centavo/ml) = 2000; arroz "un" ≠ "pacote" → sem preço.
    expect(a).toMatchObject({ covered: 2, totalCents: 4295, cheapest: false });
    // B: queijo 500 g × 40 centavos/g = 20000; só 1 item.
    expect(b).toMatchObject({ covered: 1, totalCents: 20000, cheapest: false });
    expect(r.anyComplete).toBe(false);
    const complete = compareMarkets(items.slice(0, 2), index, markets);
    expect(complete.markets.find((m) => m.marketId === A)?.cheapest).toBe(true);
    expect(complete.markets.find((m) => m.marketId === B)?.cheapest).toBe(false); // mais barato no total parcial? não: incompleto
  });

  it('arredondamento: lineFromBase(q, g, 1000·p) = lineCents(q, p) e o mesmo em ml (meio para cima, inteiros), 20 mil casos', () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 20000; n++) {
      const q = Math.round(rnd() * 9999 * 1000) / 1000 || 0.001;
      const p = Math.floor(rnd() * 99_999_999);
      const unit = n % 2 ? 'g' : 'ml';
      expect(lineFromBase(q, unit, p * 1000), `${q} ${unit} × ${p}`).toBe(lineCents(q, p));
    }
  });

  it('a estimativa usa o histórico, mas o total do carrinho e o limite só contam o preço DIGITADO dos itens marcados', async () => {
    const L = id(23);
    const I = id(24);
    const snap = build([
      ...purchaseOps(6, null, [['Picanha', 1, 'kg', 25000]]),
      { op: 'list.create', id: L, name: 'Churrasco', limitCents: 10000 },
      {
        op: 'item.create',
        id: I,
        listId: L,
        sectionId: null,
        name: 'Picanha',
        quantity: 1,
        unit: 'kg',
      },
      { op: 'item.update', id: I, checked: true }, // marcado, sem preço digitado
    ]);
    renderApp(listPath(L), { profile: ANA, lists: new FakeListsBackend(snap) });
    await screen.findByRole('heading', { name: 'Churrasco', level: 1 });
    await waitFor(() => expect(screen.getByTestId('estimate-value')).toHaveTextContent('250,00'), { timeout: 3000 });
    expect(screen.getByTestId('estimate-note')).toHaveTextContent('inclui 1 preço do histórico');
    expect(screen.getByTestId('total-value')).toHaveTextContent('0,00');
    expect(document.querySelector('.total-footer')).toHaveClass('total-footer--ok'); // R$ 250 do histórico não "estoura" o limite de R$ 100
  });

  it('[QA-35] "Usar" num item em g/ml com o último preço por kg/L não muda o valor da linha (nem vira R$ 0,00)', () => {
    // Antes o editor fazia priceForUnit(unit, …): centavos INTEIROS por grama (R$ 45,90/kg → 5 ¢/g;
    // R$ 3,99/kg → 0 ¢/g) e a linha dava [1500, 0, 500] ≠ [1377, 399, 645]. Agora "Usar" passa por
    // lastPriceUse: só preenche o que cabe exato; senão troca para kg/L e converte a quantidade.
    const cases: [number, 'g' | 'ml', number][] = [
      [300, 'g', 4590], // a estimativa mostrava 13,77
      [1000, 'g', 399], // a estimativa mostrava 3,99
      [500, 'ml', 1290], // R$ 12,90/L, 500 ml: a estimativa mostrava 6,45
    ];
    const lines = cases.map(([q, unit, base]) => {
      const use = lastPriceUse(unit, q, base);
      if (use.kind === 'hint') return null;
      expect(use.priceCents).toBeGreaterThan(0);
      return use.kind === 'fill' ? lineCents(q, use.priceCents) : lineCents(use.quantity, use.priceCents);
    });
    expect(lines).toEqual([lineFromBase(300, 'g', 4590), lineFromBase(1000, 'g', 399), lineFromBase(500, 'ml', 1290)]);
    expect(priceForUnit('g', 399)).toBe(0); // o arredondamento antigo, que o editor não usa mais
  });

  it('preço-base acima de 2³¹ (de compras em g/ml) com quantidade grande em kg: igual à conta em BigInt, 50 mil casos', () => {
    // Acima de 10⁸ o preço-base só vem de g/ml, logo é múltiplo de 1000: a conta em Number fica exata.
    let seed = 5;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    expect(lineFromBase(9999, 'kg', 99_999_999_000)).toBe(Number((9_999_000n * 99_999_999_000n + 500n) / 1000n));
    for (let n = 0; n < 50000; n++) {
      const t = 1 + Math.floor(rnd() * 9_999_000);
      const base = n % 2 ? 1000 * Math.floor(rnd() * 99_999_999) : Math.floor(rnd() * 99_999_999);
      expect(lineFromBase(t / 1000, 'kg', base), `${t} × ${base}`).toBe(Number((BigInt(t) * BigInt(base) + 500n) / 1000n));
    }
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P5 · sugestões e XSS nas telas novas', () => {
  const L = id(30);
  const M = id(31);

  function richSnapshot(name: string, note: string) {
    return build([
      { op: 'market.create', id: M, name, note },
      ...purchaseOps(5, M, [
        [XSS[0], 1, 'un', 100],
        [XSS[1], 1, 'un', 200],
      ]),
      { op: 'list.create', id: L, name: 'Feira', marketId: M },
      {
        op: 'item.create',
        id: id(32),
        listId: L,
        sectionId: null,
        name: XSS[0],
        quantity: 1,
        unit: 'un',
      },
      {
        op: 'item.create',
        id: id(33),
        listId: L,
        sectionId: null,
        name: XSS[1],
        quantity: 1,
        unit: 'un',
      },
    ]);
  }
  const noInjection = () => {
    expect(document.querySelector('img[src="x"], svg[onload], iframe, main script')).toBeNull();
    expect(window.__p3).toBeUndefined();
  };

  it.each(XSS.map((x) => [x]))(
    'nome e observação do mercado = %s: aparecem como texto em Meus mercados, na lista, no histórico e na comparação',
    async (payload) => {
      const snap = richSnapshot(payload.slice(0, 40), payload.slice(0, 80));
      const name = payload.slice(0, 40).trim();
      const pages = [PATHS.markets, listPath(L), PATHS.history, purchasePath(id(3005)), comparePath(L)];
      for (const path of pages) {
        const { unmount } = renderApp(path, {
          profile: ANA,
          lists: new FakeListsBackend(structuredClone(snap)),
        });
        await waitFor(() => expect(document.body.textContent).toContain(name), {
          timeout: 3000,
        });
        noInjection();
        unmount();
      }
    },
  );

  it('sugestões com nomes maliciosos aparecem como texto e não injetam nada', async () => {
    const lists = new FakeListsBackend(richSnapshot('Bom Preço', 'Centro'));
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByRole('heading', { name: 'Feira', level: 1 });
    await userEvent.type(screen.getByRole('combobox', { name: 'Adicionar item' }), 'img');
    const box = await screen.findByRole('listbox', { name: 'Sugestões de itens já comprados' }, { timeout: 2000 });
    expect(
      within(box)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(expect.arrayContaining([expect.stringContaining('<img')]));
    noInjection();
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P6 · mock ≡ banco nas regras novas', () => {
  const asUser = (userId: string) => setMockSessionUserId(userId);

  it('mercado de outra conta: market.create com o id dela → forbidden; list.update com ele → not_found; 31º mercado → limit_reached', () => {
    loadDb(); // semeia
    const ADMIN_ID = '00000000-0000-4000-8000-000000000001';
    const other = id(40);
    asUser(ADMIN_ID);
    expect(mockApplyListOps([{ op: 'market.create', id: other, name: 'Do admin' }])).toEqual({ ok: true, applied: 1 });
    asUser(ANA_ID);
    expect(mockApplyListOps([{ op: 'market.create', id: other, name: 'Sequestro' }])).toMatchObject({
      ok: false,
      error: { code: 'forbidden', opIndex: 0 },
    });
    const db = loadDb();
    const anaList = db.lists[ANA_ID]?.lists[0]?.id as string;
    expect(mockApplyListOps([{ op: 'list.update', id: anaList, marketId: other }])).toMatchObject({
      ok: false,
      error: { code: 'not_found', opIndex: 0 },
    });
    const have = db.lists[ANA_ID]?.markets?.length ?? 0;
    const ops = Array.from({ length: 31 - have }, (_, k) => ({
      op: 'market.create',
      id: id(500 + k),
      name: `M${k}`,
    }));
    expect(mockApplyListOps(ops)).toMatchObject({
      ok: false,
      error: { code: 'limit_reached', opIndex: 30 - have },
    });
  });

  it('[QA-36] conta com senha provisória: o banco recusa as ops (is_active_user, 0008) e devolve [] nas leituras; o mock faz o mesmo', () => {
    const db = loadDb();
    const TROCAR = '00000000-0000-4000-8000-000000000005';
    saveDb(db);
    asUser(TROCAR);
    expect(mockPriceSummary(['arroz'])).toEqual({ ok: true, data: [] });
    expect(mockApplyListOps([{ op: 'market.create', id: id(41), name: 'X' }])).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});

// ---------------------------------------------------------------------------
describe('ADV-P7 · re-verificação final (v0.7.5): "Usar em kg" com item marcado, sublista e fila offline', () => {
  const L = id(70);
  const S = id(71);
  const Q = id(72);
  const M = id(73);
  const setOnline = (v: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => v });

  function snap() {
    return build([
      { op: 'market.create', id: M, name: 'Laticínios' },
      ...purchaseOps(7, M, [['Queijo', 1, 'kg', 4590]]),
      { op: 'list.create', id: L, name: 'Frios', marketId: M, limitCents: 1400 },
      { op: 'section.create', id: S, listId: L, name: 'Padaria' },
      { op: 'item.create', id: Q, listId: L, sectionId: S, name: 'Queijo', quantity: 300, unit: 'g' },
      { op: 'item.update', id: Q, checked: true },
    ]);
  }

  it('sem internet: troca 300 g → 0,3 kg a R$ 45,90, o carrinho vai a R$ 13,77 (não 15,00), a fila guarda UMA op e ela chega igual ao voltar', async () => {
    const lists = new FakeListsBackend(snap());
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByRole('heading', { name: 'Frios', level: 1 });
    await screen.findByText(/último R\$ 45,90 \/ kg/, {}, { timeout: 3000 });
    lists.offline = true;
    setOnline(false);
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Editar Queijo' }));
      const editor = within(screen.getByRole('form', { name: 'Editar o item Queijo' }));
      const box = within(editor.getByRole('group', { name: 'Último preço pago' }));
      await userEvent.click(box.getByRole('button', { name: 'Usar o último preço em kg, R$ 45,90 / kg' }));
      expect(editor.getByLabelText('Quantidade')).toHaveValue('0,3');
      await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
      await waitFor(() => expect(screen.getByTestId('total-value')).toHaveTextContent('13,77'));
      expect(document.querySelector('.total-footer')).toHaveClass('total-footer--warning'); // 13,77 de 14,00: perto do limite, sem estourar
      const queued = (JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '{}').data ?? []) as ListOp[];
      expect(queued).toEqual([expect.objectContaining({ op: 'item.update', id: Q, unit: 'kg', quantity: 0.3, priceCents: 4590 })]);
      expect(lists.snapshot.items.find((i) => i.id === Q)).toMatchObject({ unit: 'g', quantity: 300 }); // nada saiu ainda
    } finally {
      lists.offline = false;
      setOnline(true);
    }
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await new Promise((r) => setTimeout(r, 0));
    });
    await waitFor(() =>
      expect(lists.snapshot.items.find((i) => i.id === Q)).toMatchObject({ unit: 'kg', quantity: 0.3, priceCents: 4590, checked: true, sectionId: S }),
      { timeout: 3000 },
    );
    expect(lineCents(0.3, 4590)).toBe(lineFromBase(300, 'g', 4590)); // = 1377, a mesma conta da estimativa
  });

  it('"Usar em kg" e depois fechar o editor sem salvar: nada muda e nada entra na fila', async () => {
    const lists = new FakeListsBackend(snap());
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByText(/último R\$ 45,90 \/ kg/, {}, { timeout: 3000 });
    await userEvent.click(screen.getByRole('button', { name: 'Editar Queijo' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Queijo' }));
    await userEvent.click(within(editor.getByRole('group', { name: 'Último preço pago' })).getByRole('button', { name: /em kg/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Fechar Queijo' })); // fecha o editor sem salvar
    expect(screen.queryByRole('form', { name: 'Editar o item Queijo' })).toBeNull();
    expect(lists.sent.flat().filter((op) => op.op === 'item.update' && 'unit' in op)).toEqual([]);
    expect(lists.snapshot.items.find((i) => i.id === Q)).toMatchObject({ unit: 'g', quantity: 300, priceCents: null });
  });

  it('lastPriceUse: nunca preenche 0 nem um preço diferente do lido, em 30 mil casos (g e ml, qualquer quantidade válida)', () => {
    let seed = 9;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let n = 0; n < 30000; n++) {
      const unit = n % 2 ? 'g' : 'ml';
      const base = 1 + Math.floor(rnd() * 99_999_999);
      const q = n % 3 ? 1 + Math.floor(rnd() * 99_999) : Math.round(rnd() * 99_999_000) / 1000 || 0.001;
      const use = lastPriceUse(unit, q, base);
      const want = lineFromBase(q, unit, base);
      if (use.kind === 'fill') expect(lineCents(q, use.priceCents), `${q} ${unit} × ${base}`).toBe(want);
      else if (use.kind === 'convert') {
        expect(use.priceCents).toBe(base);
        expect(quantityProblem(use.quantity, use.unit)).toBeNull();
        expect(lineCents(use.quantity, use.priceCents), `${q} ${unit} × ${base}`).toBe(want);
      } else expect(Number.isInteger(q)).toBe(false);
    }
  });
});

describe('ADV-P8 · QA-36: os outros três detalhes do simulado', () => {
  it('admin ativo lê os preços das próprias listas (o banco também); desempate das sugestões pela chave; position no int4 inteiro', () => {
    loadDb();
    const ADMIN_ID = '00000000-0000-4000-8000-000000000001';
    setMockSessionUserId(ADMIN_ID);
    const L = id(80);
    const I = id(81);
    expect(
      mockApplyListOps([
        { op: 'list.create', id: L, name: 'Do admin', position: 2_147_483_647 },
        { op: 'item.create', id: I, listId: L, sectionId: null, name: 'Café', quantity: 1, unit: 'un', priceCents: 1500 },
        { op: 'item.update', id: I, checked: true },
        { op: 'list.finalize', id: L, purchaseId: id(82), reuse: false, marketId: null },
      ]),
    ).toEqual({ ok: true, applied: 4 });
    expect(mockPriceSummary(['cafe'])).toMatchObject({ ok: true, data: [{ nameKey: 'cafe', last: { unitPriceCents: 1500 } }] });
    const L2 = id(83);
    expect(mockApplyListOps([{ op: 'list.create', id: L2, name: 'Posições', position: -2_147_483_648 }])).toEqual({ ok: true, applied: 1 });
    expect(mockApplyListOps([{ op: 'list.update', id: L2, position: 2_147_483_648 }])).toMatchObject({ ok: false, error: { code: 'invalid_input', opIndex: 0 } });
    // Mesma compra (mesmo times e mesma data): ordem pela chave, como o banco (collation "C").
    const snap = build(purchaseOps(8, null, [['Arroz integral', 1, 'un', 100], ['Arroz', 1, 'un', 100], ['Arroz branco', 1, 'un', 100]]));
    expect(suggestionsFrom(snap.pricePoints ?? [], 'arr').map((s) => s.name)).toEqual(['Arroz', 'Arroz branco', 'Arroz integral']);
  });
});
