// @ts-check
// Testes ADVERSARIAIS do banco da Parte 3 (mercados e preços pagos, migration 0015).
// Relatório: docs/reviews/p3.md. Mesmo padrão de adversarial-lists.test.mjs:
// `finding('QA-xx', …)` = achado ABERTO: o teste roda e confere o comportamento
// ESPERADO; enquanto falhar, aparece como "# TODO QA-xx ABERTO" sem quebrar o
// `npm test` (ver support/finding.mjs). Corrigido, troque por `it(...)`.
// QA-30, QA-31 e QA-32 foram corrigidos na 0016 e viraram `it(...)`; não há achado aberto aqui.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { as, asService, asUser, createDb, createUser, resetListOpsRate, rows } from '../../supabase/tests/support/db.mjs';
import { itemKey } from '../../supabase/tests/support/item-key.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** @type {import('@electric-sql/pglite').PGlite} */
const db = await createDb();
const A = await createUser(db, 'mkt.a', { status: 'active' });
const B = await createUser(db, 'mkt.b', { status: 'active' });
const ADMIN = await createUser(db, 'mkt.admin', { role: 'admin', status: 'active' });

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db); // o limite de 60 lotes/min tem teste próprio (lists-qa-fixes)
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}
/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
}
/** @param {any} r @param {string} code @param {number} [opIndex] */
function err(r, code, opIndex) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
  if (opIndex !== undefined) assert.equal(r.error.opIndex, opIndex, JSON.stringify(r));
}
/** @param {string} who @param {unknown} keys */
async function summary(who, keys) {
  return (await asUser(db, who, (d) => rows(d, 'select public.price_summary($1::text[]) as r', [keys])))[0].r;
}
/** @param {string} who @param {string} prefix */
async function suggest(who, prefix) {
  return (await asUser(db, who, (d) => rows(d, 'select public.item_suggestions($1::text) as r', [prefix])))[0].r;
}
/** @param {string} who @param {string} name */
async function market(who, name) {
  const id = randomUUID();
  await ok(who, [{ op: 'market.create', id, name }]);
  return id;
}
/**
 * Lista com itens marcados COM preço, finalizada (reaproveitada).
 * @param {string} who @param {string|null} marketId @param {Array<[string, number]>} items [nome, preço]
 */
async function buy(who, marketId, items) {
  const list = randomUUID();
  const purchase = randomUUID();
  /** @type {any[]} */
  const ops = [{ op: 'list.create', id: list, name: 'Compra', ...(marketId ? { marketId } : {}) }];
  for (const [name, price] of items) {
    const id = randomUUID();
    ops.push({ op: 'item.create', id, listId: list, name, quantity: 1, unit: 'un', priceCents: price }, { op: 'item.update', id, checked: true });
  }
  ops.push({ op: 'list.finalize', id: list, purchaseId: purchase, reuse: true });
  await ok(who, ops);
  return { list, purchase };
}
/** Fotografia das linhas de uma conta nas tabelas da Parte 3 (para provar "nada mudou"). @param {string} who */
async function snapshot(who) {
  const q = async (/** @type {string} */ t) => rows(db, `select * from public.${t} where owner_id = $1 order by id`, [who]);
  return { markets: await q('markets'), purchases: await q('purchases'), price_points: await q('price_points'), lists: await q('shopping_lists') };
}

// Dados de B que A tenta usar, ler ou inferir.
const bMarket = await market(B, 'Empório do B');
const bBuy = await buy(B, bMarket, [['Caviar Beluga', 99900], ['Trufa Branca', 45000], ['Arroz', 2500]]);
const aMarket = await market(A, 'Mercado da A');
await buy(A, aMarket, [['Arroz', 2300]]);

// ---------------------------------------------------------------------------
describe('MKT-1 · isolamento: A não usa, não lê nem infere mercado ou preço de B', () => {
  it('marketId de B em list.create, list.update e list.finalize: not_found, lote desfeito, nada de A nem de B muda', async () => {
    const beforeA = await snapshot(A);
    const beforeB = await snapshot(B);
    const L = randomUUID();
    err(await apply(A, [{ op: 'list.create', id: L, name: 'Tentativa', marketId: bMarket }]), 'not_found', 0);
    const own = randomUUID();
    await ok(A, [{ op: 'list.create', id: own, name: 'Minha' }]);
    const afterCreate = await snapshot(A);
    err(await apply(A, [{ op: 'list.update', id: own, marketId: bMarket }]), 'not_found', 0);
    const item = randomUUID();
    err(
      await apply(A, [
        { op: 'item.create', id: item, listId: own, name: 'Arroz', quantity: 1, unit: 'un', priceCents: 1 },
        { op: 'item.update', id: item, checked: true },
        { op: 'list.finalize', id: own, purchaseId: randomUUID(), reuse: true, marketId: bMarket },
      ]),
      'not_found',
      2,
    );
    assert.deepEqual(await snapshot(A), afterCreate, 'só a lista "Minha" (sem mercado) foi criada');
    assert.equal(afterCreate.price_points.length, beforeA.price_points.length, 'nenhum preço com o mercado de B');
    assert.deepEqual(await snapshot(B), beforeB);
  });

  it('purchaseId de uma compra de B no finalize de A: forbidden, sem preço novo; a compra e os preços de B ficam iguais', async () => {
    const beforeB = await snapshot(B);
    const L = randomUUID();
    const item = randomUUID();
    const r = await apply(A, [
      { op: 'list.create', id: L, name: 'Colisão' },
      { op: 'item.create', id: item, listId: L, name: 'Arroz', quantity: 1, unit: 'un', priceCents: 1 },
      { op: 'item.update', id: item, checked: true },
      { op: 'list.finalize', id: L, purchaseId: bBuy.purchase, reuse: true },
    ]);
    err(r, 'forbidden', 3);
    assert.deepEqual(await snapshot(B), beforeB);
    assert.equal((await rows(db, 'select 1 from public.shopping_lists where id = $1', [L])).length, 0, 'lote inteiro desfeito');
  });

  it('market.create com o id do mercado de B: forbidden e o mercado de B não muda (só revela que o uuid existe — QA-33)', async () => {
    const before = await rows(db, 'select * from public.markets where id = $1', [bMarket]);
    err(await apply(A, [{ op: 'market.create', id: bMarket, name: 'Sequestro' }]), 'forbidden', 0);
    err(await apply(A, [{ op: 'market.update', id: bMarket, name: 'Sequestro' }]), 'not_found', 0);
    await ok(A, [{ op: 'market.delete', id: bMarket }]); // idempotente: para A, ele "não existe"
    assert.deepEqual(await rows(db, 'select * from public.markets where id = $1', [bMarket]), before);
  });

  it('price_summary com as chaves de B e item_suggestions com cada prefixo dos nomes de B: só o que é de A', async () => {
    assert.deepEqual(await summary(A, ['caviar beluga', 'trufa branca']), []);
    const s = await summary(A, ['arroz', 'caviar beluga']);
    assert.equal(s.length, 1);
    assert.equal(s[0].last.unit_price_cents, 2300, 'o preço de A, não o de B (2500)');
    assert.deepEqual(s[0].markets.map((/** @type {any} */ m) => m.market_id), [aMarket]);
    for (const name of ['caviar beluga', 'trufa branca']) {
      for (let n = 1; n <= name.length; n++) {
        const got = await suggest(A, name.slice(0, n));
        assert.ok(got.every((/** @type {any} */ g) => g.name === 'Arroz'), `prefixo "${name.slice(0, n)}": ${JSON.stringify(got)}`);
      }
    }
    // 300 chaves "no escuro" também não devolvem nada de B.
    const keys = Array.from({ length: 300 }, (_, i) => (i === 0 ? 'trufa branca' : `chave ${i}`));
    assert.deepEqual(await summary(A, keys), []);
  });

  it('o admin ativo e o MESMO token de A depois de desativada recebem [] e 0 linhas', async () => {
    assert.deepEqual(await summary(ADMIN, ['caviar beluga', 'arroz']), []);
    assert.deepEqual(await suggest(ADMIN, 'c'), []);
    const C = await createUser(db, 'mkt.c', { status: 'active' });
    await buy(C, await market(C, 'M'), [['Feijão', 900]]);
    assert.equal((await summary(C, ['feijao'])).length, 1);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [C]);
    assert.deepEqual(await summary(C, ['feijao']), []);
    assert.deepEqual(await suggest(C, 'f'), []);
    const seen = await asUser(db, C, (d) => rows(d, 'select (select count(*) from public.markets)::int m, (select count(*) from public.price_points)::int p'));
    assert.deepEqual(seen, [{ m: 0, p: 0 }]);
  });
});

// ---------------------------------------------------------------------------
describe('MKT-2 · escrita direta e preço forjado', () => {
  it('authenticated não escreve em markets/price_points/purchases fora da RPC (nem o "zerar market_id" que a FK pode)', async () => {
    // (0016, QA-30: price_points não tem mais market_id; tenta mexer no retrato do mercado.)
    const [{ id: pp }] = await rows(db, 'select id from public.price_points where owner_id = $1 limit 1', [A]);
    const [{ id: pu }] = await rows(db, 'select id from public.purchases where owner_id = $1 and market_id is not null limit 1', [A]);
    const attempts = [
      [`insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
          values ($1, '${pu}', 'Arroz', 'arroz', 'un', 'un', 1, 1, now())`, [A]],
      [`insert into public.markets (id, owner_id, name) values ($2, $1, 'Direto')
          on conflict (id) do update set name = 'Upsert'`, [A, aMarket]],
      [`update public.price_points set market_name = null where id = $1`, [pp]],
      [`update public.purchases set market_id = null where id = $1`, [pu]],
      [`delete from public.price_points where id = $1`, [pp]],
      [`update public.markets set name = 'Direto' where id = $1`, [aMarket]],
    ];
    const before = await snapshot(A);
    for (const [sql, params] of attempts) {
      await assert.rejects(asUser(db, A, (d) => d.query(/** @type {string} */ (sql), /** @type {any[]} */ (params))), /escrita direta|permission denied/, String(sql));
    }
    assert.deepEqual(await snapshot(A), before);
  });

  it('ninguém de fora tem TRUNCATE, TRIGGER ou REFERENCES em markets e price_points', async () => {
    const got = await rows(
      db,
      `select r.rolname, c.relname, p.priv
         from (values ('anon'), ('authenticated'), ('service_role')) r(rolname)
         cross join (values ('markets'), ('price_points')) c(relname)
         cross join (values ('TRUNCATE'), ('TRIGGER'), ('REFERENCES')) p(priv)
        where has_table_privilege(r.rolname, ('public.' || c.relname)::regclass, p.priv)`,
    );
    assert.deepEqual(got, []);
  });

  it('o finalize não aceita campos para forjar o preço pago: dono, mercado, preço e data vêm do servidor', async () => {
    const L = randomUUID();
    const item = randomUUID();
    await ok(A, [
      { op: 'list.create', id: L, name: 'Forja', marketId: aMarket },
      { op: 'item.create', id: item, listId: L, name: 'Queijo', quantity: 500, unit: 'g', priceCents: 7 },
      { op: 'item.update', id: item, checked: true },
    ]);
    for (const extra of [{ ownerId: B }, { priceCents: 1 }, { boughtAt: '2000-01-01T00:00:00Z' }, { marketName: 'Falso' }, { items: [] }]) {
      err(await apply(A, [{ op: 'list.finalize', id: L, purchaseId: randomUUID(), reuse: true, ...extra }]), 'invalid_input', 0);
    }
    const P = randomUUID();
    await ok(A, [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }]);
    // (0016, QA-30: o mercado do preço vem da compra.)
    const [pp] = await rows(db, `select pp.owner_id, pu.market_id, pp.market_name, pp.unit, pp.unit_price_cents::int c, pp.bought_at = pu.finished_at same
                                   from public.price_points pp join public.purchases pu on pu.id = pp.purchase_id where pp.purchase_id = $1`, [P]);
    assert.deepEqual(pp, { owner_id: A, market_id: aMarket, market_name: 'Mercado da A', unit: 'g', c: 7000, same: true });
  });
});

// ---------------------------------------------------------------------------
describe('MKT-3 · abuso: curingas, tetos, apagar em massa e custo', () => {
  it('%, _ e \\ no prefixo não são curinga (no meio do texto); nas pontas são pontuação e saem pela item_key', async () => {
    const W = await createUser(db, 'mkt.curinga', { status: 'active' });
    await buy(W, null, [['a%b', 1], ['a_b', 1], ['a\\b', 1], ['axb', 1], ['ab', 1]]);
    const names = async (/** @type {string} */ p) => (await suggest(W, p)).map((/** @type {any} */ g) => g.name).sort();
    assert.deepEqual(await names('a%b'), ['a%b']);
    assert.deepEqual(await names('a_b'), ['a_b']);
    assert.deepEqual(await names('a\\b'), ['a\\b']);
    assert.deepEqual(await names('a%'), ['a%b', 'a\\b', 'a_b', 'ab', 'axb'], '"a%" vira a chave "a" (pontuação da ponta sai)');
    assert.deepEqual(await summary(W, ['a%', 'a_b%', "a' or '1'='1", 'a%b']), (await summary(W, ['a%b'])));
  });

  it('teto de 30 mercados vale dentro do mesmo lote (31 market.create → limit_reached na 31ª, lote desfeito)', async () => {
    const M = await createUser(db, 'mkt.teto', { status: 'active' });
    const ops = Array.from({ length: 31 }, (_, i) => ({ op: 'market.create', id: randomUUID(), name: `M${i}` }));
    err(await apply(M, ops), 'limit_reached', 30);
    assert.equal((await rows(db, 'select count(*)::int n from public.markets where owner_id = $1', [M]))[0].n, 0);
  });

  it('purchase.delete em massa conta os preços: 10 compras de 300 preços num lote estouram o orçamento', async () => {
    const P = await createUser(db, 'mkt.massa', { status: 'active' });
    const purchases = [];
    for (let k = 0; k < 10; k++) {
      const items = Array.from({ length: 300 }, (_, i) => /** @type {[string, number]} */ ([`p${i}`, 100]));
      const L = randomUUID();
      const P2 = randomUUID();
      const create = items.map(([name, price]) => ({ op: 'item.create', id: randomUUID(), listId: L, name, quantity: 1, unit: 'un', priceCents: price }));
      await ok(P, [{ op: 'list.create', id: L, name: 'X' }, ...create.slice(0, 199)]);
      await ok(P, create.slice(199));
      await ok(P, create.slice(0, 200).map((c) => ({ op: 'item.update', id: c.id, checked: true })));
      await ok(P, create.slice(200).map((c) => ({ op: 'item.update', id: c.id, checked: true })));
      await ok(P, [{ op: 'list.finalize', id: L, purchaseId: P2, reuse: false }]);
      purchases.push(P2);
    }
    // 9 compras × 301 = 2709; a 10ª passa de 3000.
    err(await apply(P, purchases.map((id) => ({ op: 'purchase.delete', id }))), 'batch_too_large', 9);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where owner_id = $1', [P]))[0].n, 3000, 'lote desfeito');
    await ok(P, purchases.slice(0, 9).map((id) => ({ op: 'purchase.delete', id })));
  });

  // QA-30 corrigido na 0016: price_points não tem market_id (o mercado vem da compra).
  it('[QA-30] apagar um mercado com 20 mil preços pagos não reescreve 20 mil linhas num lote (o orçamento é de 3000)', async () => {
      const H = await createUser(db, 'mkt.apagar', { status: 'active' });
      const M = await market(H, 'Favorito');
      // Carga como superusuário: 67 compras × 300 preços, todos no mercado M, updated_at antigo.
      await db.exec(`
        insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items, market_id, market_name)
          select gen_random_uuid(), '${H}', 'C' || g, now() - (g || ' days')::interval, 0, '[]', '${M}', 'Favorito' from generate_series(1, 67) g;
        insert into public.price_points (owner_id, purchase_id, market_name, name, name_key, unit, base_unit, quantity,
                                         unit_price_cents, bought_at, created_at, updated_at)
          select '${H}', p.id, 'Favorito', 'p' || s, 'p' || s, 'un', 'un', 1, 100, p.finished_at, p.finished_at, p.finished_at
            from public.purchases p cross join generate_series(1, 300) s where p.owner_id = '${H}';`);
      const t0 = performance.now();
      const r = await apply(H, [{ op: 'market.delete', id: M }]);
      const ms = performance.now() - t0;
      const [{ n }] = await rows(db, `select count(*)::int n from public.price_points where owner_id = $1 and updated_at > now() - interval '1 hour'`, [H]);
      assert.ok(n <= 3000, `market.delete (${JSON.stringify(r)}) reescreveu ${n} preços em ${ms.toFixed(0)} ms (PGlite); conta 1 no orçamento`);
      assert.deepEqual(r, { ok: true, applied: 1 });
      assert.equal(n, 0, 'nenhum preço pago é reescrito');
      // As compras ficam sem mercado e guardam o nome; o preço continua com o retrato.
      const [c] = await rows(db, `select count(*) filter (where market_id is null and market_name = 'Favorito')::int ok, count(*)::int n from public.purchases where owner_id = $1`, [H]);
      assert.deepEqual(c, { ok: 67, n: 67 });
  });

  it('leituras no pior caso com 150 mil preços: price_summary com 300 chaves cobrindo TODAS as linhas e item_suggestions("a") com 150 mil nomes', { timeout: 300000 }, async (t) => {
    /** @param {string} who @param {number} names */
    const load = (who, names) => db.exec(`
      insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items)
        select gen_random_uuid(), '${who}', 'C' || g, now() - (g || ' minutes')::interval, 0, '[]' from generate_series(1, 500) g;
      insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
        select '${who}', p.id, 'a' || ((p.rn * 300 + s) % ${names}), 'a' || ((p.rn * 300 + s) % ${names}), 'un', 'un', 1, 100, p.finished_at
          from (select id, finished_at, row_number() over (order by finished_at) rn from public.purchases where owner_id = '${who}') p
          cross join generate_series(1, 300) s;
      analyze public.price_points;`);
    const S = await createUser(db, 'mkt.pior.resumo', { status: 'active' });
    const G = await createUser(db, 'mkt.pior.sugestao', { status: 'active' });
    await load(S, 300);
    await load(G, 150000);
    const keys = Array.from({ length: 300 }, (_, i) => `a${i}`);
    await summary(S, keys);
    let t0 = performance.now();
    assert.equal((await summary(S, keys)).length, 300);
    const tSum = performance.now() - t0;
    await suggest(G, 'a');
    t0 = performance.now();
    assert.equal((await suggest(G, 'a')).length, 8);
    const tSug = performance.now() - t0;
    t.diagnostic(`PGlite: price_summary(300 chaves × 500 linhas) = ${tSum.toFixed(0)} ms; item_suggestions('a', 150 mil nomes) = ${tSug.toFixed(0)} ms`);
    assert.ok(tSum < 3000 && tSug < 3000, `${tSum} / ${tSug} ms`);
  });
});

// ---------------------------------------------------------------------------
describe('MKT-4 · item_key: banco = referência JS; variações do mesmo texto', () => {
  it('fuzz: 3000 textos com acentos, NFD, espaços Unicode, invisíveis, pontuação e emoji dão a MESMA chave no banco e na referência JS', async () => {
    const alphabet = ['a', 'B', 'é', 'É', 'ç', 'Ç', 'ñ', ' ', '\u00a0', '\u2003', '\u200b', '\u200e', '\u0301', '\u0327', '-', '.', '!', '«', '»', '…',
      '\t', '\n', '\u0085', '\u3000', 'ǅ', 'ß', 'İ', 'ı', 'ﬁ', '😀', '\u2028', 'x', 'Z', 'ü', 'Ü', 'ã', 'Ã', '\\', '%', '_', "'", '"', '\u007f', '\u0001', 'ª', 'º', '\ufeff', '\u00ad'];
    let seed = 20261220;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const samples = Array.from({ length: 3000 }, () => Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(''));
    const got = await rows(db, 'select app_private.item_key(x) k from unnest($1::text[]) with ordinality u(x, i) order by i', [samples]);
    const diffs = samples.filter((s, i) => got[i].k !== itemKey(s));
    assert.deepEqual(diffs.slice(0, 5), [], `${diffs.length} divergências`);
  });

  // QA-31 corrigido na 0016 (banco, referência JS e itemKey do front).
  it('[QA-31] marcas invisíveis de direção e formatação (U+200E/200F, U+202A–202E, U+2066–2069, U+2061–2064, U+180E) não mudam a chave', async () => {
      const variants = ['arroz\u200e', '\u200farroz', '\u202aarroz\u202c', '\u2068arroz\u2069', 'arr\u2063oz', 'arroz\u180e'];
      const got = await rows(db, 'select x, app_private.item_key(x) k from unnest($1::text[]) x', [variants]);
      // Escapa tudo fora do ASCII visível: o leitor de TAP do Node 18 quebra com U+200E cru na mensagem.
      const esc = (/** @type {string} */ x) => x.replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
      const wrong = got.filter((g) => g.k !== 'arroz').map((g) => esc(g.x));
      assert.deepEqual(wrong, [], `chave diferente de "arroz" para ${wrong.join(', ')}`);
      // A referência JS (e o front, que passa nos mesmos vetores) dá o mesmo.
      assert.deepEqual(variants.map((v) => itemKey(v)), variants.map(() => 'arroz'));
      // Pontas novas (U+2010–2012, „‚‹›).
      const ends = ['‐arroz‑', '‒arroz', '„arroz‚', '‹arroz›'];
      const got2 = await rows(db, 'select app_private.item_key(x) k from unnest($1::text[]) x', [ends]);
      assert.deepEqual(got2.map((g) => g.k), ends.map(() => 'arroz'));
  });

  // QA-32 corrigido na 0016: lo_name/lo_note sem \s (lista fixa de espaços, igual à item_key).
  it('[QA-32] nome e observação juntam NBSP e U+2003 como espaço comum, em qualquer locale', async () => {
    const Q = await createUser(db, 'mkt.espacos', { status: 'active' });
    const m = randomUUID();
    const L = randomUUID();
    await ok(Q, [
      { op: 'market.create', id: m, name: '\u00a0Atacado\u2003\u2003Sul\u00a0', note: 'perto\u00a0\u00a0do\u2003metrô' },
      { op: 'list.create', id: L, name: 'Feira\u00a0do\u2003sábado' },
    ]);
    const [mk] = await rows(db, 'select name, note from public.markets where id = $1', [m]);
    const [ls] = await rows(db, 'select name from public.shopping_lists where id = $1', [L]);
    assert.deepEqual([mk.name, mk.note, ls.name], ['Atacado Sul', 'perto do metrô', 'Feira do sábado']);
    const src = await rows(db, `select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                 where n.nspname = 'app_private' and p.proname in ('lo_name', 'lo_note', 'item_key')`);
    for (const f of src) assert.doesNotMatch(f.prosrc, /\\s/, f.proname);
  });
});

// ---------------------------------------------------------------------------
describe('MKT-5 · conta: exportação, exclusão e refinalizar', () => {
  it('export_lists(A) traz os mercados e preços de A e nenhum id, nome ou preço de B', async () => {
    const ex = (await asService(db, (d) => rows(d, 'select public.export_lists($1) as r', [A])))[0].r;
    const text = JSON.stringify(ex);
    assert.ok(ex.markets.some((/** @type {any} */ m) => m.id === aMarket));
    assert.ok(ex.pricePoints.length >= 1 && ex.pricePoints.every((/** @type {any} */ p) => p.marketId === null || p.marketId === aMarket));
    const bIds = (await rows(db, `select id::text from public.markets where owner_id = $1 union all select id::text from public.purchases where owner_id = $1
                                   union all select id::text from public.price_points where owner_id = $1`, [B])).map((r) => r.id);
    for (const leak of [...bIds, 'Empório do B', 'Caviar', 'Trufa']) assert.ok(!text.includes(leak), `vazou ${leak}`);
  });

  it('refinalizar com o mesmo purchaseId e OUTRO mercado (ou com mais itens marcados) não grava preço nem troca o mercado', async () => {
    const R = await createUser(db, 'mkt.refin', { status: 'active' });
    const m1 = await market(R, 'Um');
    const m2 = await market(R, 'Dois');
    const L = randomUUID();
    const P = randomUUID();
    const i1 = randomUUID();
    const i2 = randomUUID();
    await ok(R, [
      { op: 'list.create', id: L, name: 'L', marketId: m1 },
      { op: 'item.create', id: i1, listId: L, name: 'Leite', quantity: 1, unit: 'un', priceCents: 500 },
      { op: 'item.update', id: i1, checked: true },
      { op: 'list.finalize', id: L, purchaseId: P, reuse: true },
    ]);
    await ok(R, [
      { op: 'item.create', id: i2, listId: L, name: 'Pão', quantity: 1, unit: 'un', priceCents: 900 },
      { op: 'item.update', id: i2, checked: true },
      { op: 'list.finalize', id: L, purchaseId: P, reuse: true, marketId: m2 },
    ]);
    const pps = await rows(db, 'select pp.name, pu.market_id from public.price_points pp join public.purchases pu on pu.id = pp.purchase_id where pp.purchase_id = $1', [P]);
    assert.deepEqual(pps, [{ name: 'Leite', market_id: m1 }]);
    assert.equal((await rows(db, 'select market_id from public.purchases where id = $1', [P]))[0].market_id, m1);
  });

  it('excluir a conta apaga mercados, compras e preços dela (e só dela)', async () => {
    const D = await createUser(db, 'mkt.excluir', { status: 'active' });
    await buy(D, await market(D, 'Some'), [['Leite', 500]]);
    const beforeB = await snapshot(B);
    await db.query('delete from public.profiles where id = $1', [D]);
    const left = await rows(db, `select (select count(*) from public.markets where owner_id = $1)::int m, (select count(*) from public.purchases where owner_id = $1)::int p,
                                        (select count(*) from public.price_points where owner_id = $1)::int pp`, [D]);
    assert.deepEqual(left, [{ m: 0, p: 0, pp: 0 }]);
    assert.deepEqual(await snapshot(B), beforeB);
  });
});

// ---------------------------------------------------------------------------
describe('MKT-6 · grants e exposição', () => {
  it('nenhuma função do public/app_private executa para anon; no public, authenticated só chama as 5 de sempre; a única definer do app_private continua a ponte do limite', async () => {
    const fns = await rows(
      db,
      `select n.nspname s, p.proname f, p.prosecdef d,
              has_function_privilege('anon', p.oid, 'execute') anon,
              has_function_privilege('authenticated', p.oid, 'execute') authd
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         left join pg_depend e on e.objid = p.oid and e.deptype = 'e'
        where n.nspname in ('public', 'app_private') and e.objid is null`,
    );
    assert.deepEqual(fns.filter((f) => f.anon).map((f) => f.f), []);
    // Parte 4 (0017, Dev Banco; a revisar pelo QA da Parte 4): share_status (leitura, invoker) e
    // as definers do comprador, que só service_role executa (adversarial-lists LST-2 confere os grants).
    // 0019 (Dev Banco; a revisar pelo QA): item_categories (leitura, invoker).
    assert.deepEqual(fns.filter((f) => f.s === 'public' && f.authd).map((f) => f.f).sort(),
      ['apply_list_ops', 'is_active_user', 'is_admin', 'item_categories', 'item_suggestions', 'price_summary', 'share_status']);
    assert.deepEqual(fns.filter((f) => f.s === 'app_private' && f.d).map((f) => f.f).sort(),
      // 0018 (QA-38): share_cancel_owner_links, só dos triggers de conta (EXECUTE para ninguém).
      ['list_ops_rate_hit', ...['apply_shared_ops', 'share_cancel_owner_links', 'share_create_rate_hit', 'share_leave', 'share_open', 'share_read', 'share_session_lookup']].sort());
    for (const f of ['price_summary', 'item_suggestions']) {
      const [x] = await rows(db, `select prosecdef, proconfig from pg_proc where proname = $1`, [f]);
      assert.deepEqual(x, { prosecdef: false, proconfig: ['search_path=""'] }, f);
    }
    await assert.rejects(as(db, { role: 'anon' }, (d) => d.query(`select public.price_summary(array['arroz'])`)), /permission denied/);
    const toml = readFileSync(join(root, 'supabase', 'config.toml'), 'utf8');
    assert.equal(/^schemas = \[(.*)\]$/m.exec(toml)?.[1], '"public"', 'app_private fora da API');
  });
});
