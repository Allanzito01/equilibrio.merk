// @ts-check
// Parte 3 · mercados, preços pagos, price_summary e item_suggestions (migrations 0015 e 0016).
// 0016 (docs/reviews/p3.md): QA-30 (price_points sem market_id; o mercado vem da compra),
// QA-31 (invisíveis de direção/formatação no item_key) e QA-32 (nomes sem \s).
// Contrato: docs/plano-parte-3.md e docs/api.md ("Mercados e preços (Parte 3)").
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate } from './support/db.mjs';
import { itemKey } from './support/item-key.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const u = {};

await (async () => {
  db = await createDb();
  u.a = await createUser(db, 'dona.a', { status: 'active' });
  u.b = await createUser(db, 'dono.b', { status: 'active' });
  u.admin = await createUser(db, 'admin', { role: 'admin', status: 'active' });
  u.pending = await createUser(db, 'pendente', { status: 'pending' });
  u.disabled = await createUser(db, 'desativada', { status: 'disabled', disabledReason: 'admin' });
  u.cap = await createUser(db, 'tetos', { status: 'active' });
  u.sug = await createUser(db, 'sugestoes', { status: 'active' });
  u.sum = await createUser(db, 'resumo', { status: 'active' });
  u.budget = await createUser(db, 'orcamento', { status: 'active' });
  u.perf = await createUser(db, 'desempenho', { status: 'active' });
})();

const VECTORS = JSON.parse(readFileSync(new URL('./fixtures/item-key-vectors.json', import.meta.url), 'utf8'));

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}

/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
  return r;
}

/** @param {any} r @param {string} code @param {number|null} [opIndex] */
function assertError(r, code, opIndex) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
  if (opIndex !== undefined) assert.equal(r.error.opIndex, opIndex, JSON.stringify(r));
}

/** @param {string} who @param {unknown} keys */
async function summary(who, keys) {
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.price_summary($1::text[]) as r', [keys]));
  return r.r;
}

/** @param {string} who @param {unknown} prefix */
async function suggest(who, prefix) {
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.item_suggestions($1::text) as r', [prefix]));
  return r.r;
}

/** @param {string} table @param {string} id */
async function row(table, id) {
  return (await rows(db, `select * from public.${table} where id = $1`, [id]))[0];
}

/**
 * Lista com itens marcados e finalizada. items: [nome, qtd, unidade, preço|null, marcado?]
 * @param {string} who
 * @param {{ market?: string|null, finalizeMarket?: string|null, items: Array<[string, number, string, number|null, boolean?]>, reuse?: boolean }} o
 */
async function buyList(who, o) {
  const list = randomUUID();
  const purchase = randomUUID();
  /** @type {any[]} */
  const ops = [{ op: 'list.create', id: list, name: 'Compra', ...(o.market !== undefined ? { marketId: o.market } : {}) }];
  for (const [name, quantity, unit, price, checked = true] of o.items) {
    const id = randomUUID();
    ops.push({ op: 'item.create', id, listId: list, name, quantity, unit, ...(price === null ? {} : { priceCents: price }) });
    if (checked) ops.push({ op: 'item.update', id, checked: true });
  }
  const fin = { op: 'list.finalize', id: list, purchaseId: purchase, reuse: o.reuse ?? true };
  if (o.finalizeMarket !== undefined) Object.assign(fin, { marketId: o.finalizeMarket });
  ops.push(fin);
  await ok(who, ops);
  return { list, purchase };
}

/** @param {string} who @param {string} name */
async function newMarket(who, name) {
  const id = randomUUID();
  await ok(who, [{ op: 'market.create', id, name }]);
  return id;
}

// ===========================================================================
describe('item_key (D9): vetores compartilhados com o front', () => {
  it('o arquivo tem os casos pedidos (NBSP, U+2003, NFD, letra fora da tabela, \\u0000)', () => {
    const inputs = VECTORS.vectors.map((/** @type {any} */ v) => v.input);
    assert.ok(inputs.some((/** @type {string} */ s) => s.includes('\u00a0')));
    assert.ok(inputs.some((/** @type {string} */ s) => s.includes('\u2003')));
    assert.ok(inputs.some((/** @type {string} */ s) => s.includes('\u0301')));
    assert.ok(VECTORS.vectors.some((/** @type {any} */ v) => v.input === 'Ýogurte' && v.key === 'Ýogurte'));
    assert.deepEqual(VECTORS.rejected.map((/** @type {any} */ v) => v.input), ['a\u0000b']);
    assert.ok(VECTORS.vectors.length >= 30);
  });

  it('o banco dá exatamente a chave de cada vetor', async () => {
    const inputs = VECTORS.vectors.map((/** @type {any} */ v) => v.input);
    const got = await rows(db, 'select x.i, app_private.item_key(x.v) as k from unnest($1::text[]) with ordinality as x(v, i) order by x.i', [inputs]);
    for (const [n, v] of VECTORS.vectors.entries()) {
      assert.equal(got[n].k, v.key, `${JSON.stringify(v.input)} (${v.note})`);
    }
  });

  it('a referência JS (support/item-key.mjs) dá a mesma chave', () => {
    for (const v of VECTORS.vectors) assert.equal(itemKey(v.input), v.key, JSON.stringify(v.input));
    assert.throws(() => itemKey('a\u0000b'));
  });

  it('exemplos do plano: "Café  Pilão" = "cafe pilão" = "CAFÉ PILÃO"', async () => {
    const r = await rows(db, `select distinct app_private.item_key(x) k from unnest(array['Café  Pilão', 'cafe pilão', 'CAFÉ PILÃO']) x`);
    assert.deepEqual(r, [{ k: 'cafe pilao' }]);
  });

  it('\\u0000 é recusado antes: em texto e em jsonb', async () => {
    await assert.rejects(db.query('select app_private.item_key($1)', ['a\u0000b']));
    await assert.rejects(db.query(`select ('["a\\u0000b"]'::jsonb) ->> 0`), /Unicode|unsupported/i);
    await assert.rejects(asUser(db, u.a, (d) => d.query('select public.price_summary($1::text[])', [['a\u0000b']])));
    await assert.rejects(asUser(db, u.a, (d) => d.query('select public.item_suggestions($1)', ['a\u0000b'])));
  });

  it('é imutável, sem unaccent, com search_path vazio', async () => {
    const [f] = await rows(
      db,
      `select p.provolatile, p.prosecdef, p.proconfig, pg_get_functiondef(p.oid) src
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.proname = 'item_key'`,
    );
    assert.equal(f.provolatile, 'i');
    assert.equal(f.prosecdef, false);
    assert.deepEqual(f.proconfig, ['search_path=""']);
    assert.doesNotMatch(f.src, /unaccent|lower\(/);
  });
});

describe('conversão para a unidade-base (D8)', () => {
  it('g×1000 → kg, ml×1000 → L; kg/L/un/pacote ficam; arredondamento meio para cima', async () => {
    const r = await rows(
      db,
      `select x.u, app_private.base_unit(x.u) b, app_private.base_price_cents(x.u, x.p)::text c
         from (values ('g', 5), ('ml', 3), ('kg', 899), ('L', 450), ('un', 250), ('pacote', 1999), ('g', 99999999)) x(u, p)`,
    );
    assert.deepEqual(
      r.map((x) => [x.u, x.b, x.c]),
      [['g', 'kg', '5000'], ['ml', 'L', '3000'], ['kg', 'kg', '899'], ['L', 'L', '450'], ['un', 'un', '250'], ['pacote', 'pacote', '1999'], ['g', 'kg', '99999999000']],
    );
    // round() do numeric é meio para cima (mesma regra de line_cents); hoje o fator é inteiro e o valor é exato.
    const [h] = await rows(db, `select round(2.5::numeric)::int a, round(0.4995::numeric * 1000)::int b`);
    assert.deepEqual(h, { a: 3, b: 500 });
  });

  it('o finalize grava o preço por unidade-base (g → R$/kg, ml → R$/L)', async () => {
    const { purchase } = await buyList(u.a, {
      items: [['Queijo ralado', 200, 'g', 7, true], ['Leite de coco', 200, 'ml', 2, true], ['Tomate', 1.5, 'kg', 899, true], ['Ovos', 2, 'duzia', 1250, true]],
    });
    const pp = await rows(db, 'select name, name_key, unit, base_unit, quantity::text q, unit_price_cents::text c from public.price_points where purchase_id = $1 order by name', [purchase]);
    assert.deepEqual(
      pp.map((p) => [p.name, p.name_key, p.unit, p.base_unit, p.q, p.c]),
      [
        ['Leite de coco', 'leite de coco', 'ml', 'L', '200.000', '2000'],
        ['Ovos', 'ovos', 'duzia', 'duzia', '2.000', '1250'],
        ['Queijo ralado', 'queijo ralado', 'g', 'kg', '200.000', '7000'],
        ['Tomate', 'tomate', 'kg', 'kg', '1.500', '899'],
      ],
    );
  });
});

// ===========================================================================
describe('ops de mercado', () => {
  it('market.create normaliza nome e observação, posição automática, idempotente', async () => {
    const m1 = randomUUID();
    const m2 = randomUUID();
    const batch = [
      { op: 'market.create', id: m1, name: '  Atacadão \t Centro ', note: '  perto   do metrô ' },
      { op: 'market.create', id: m2, name: 'Feira', note: '   ' },
    ];
    await ok(u.a, batch);
    await ok(u.a, batch);
    const a = await row('markets', m1);
    const b = await row('markets', m2);
    assert.deepEqual([a.name, a.note, b.name, b.note], ['Atacadão Centro', 'perto do metrô', 'Feira', null]);
    assert.equal(b.position, a.position + 1);
    assert.equal(a.owner_id, u.a);
    assert.equal((await rows(db, 'select count(*)::int n from public.markets where id in ($1, $2)', [m1, m2]))[0].n, 2);
  });

  it('market.update troca nome, observação (null limpa) e posição; inexistente → not_found', async () => {
    const m = randomUUID();
    await ok(u.a, [{ op: 'market.create', id: m, name: 'Extra', note: 'bairro' }]);
    await ok(u.a, [{ op: 'market.update', id: m, name: 'Extra Hiper', position: 9 }]);
    let r = await row('markets', m);
    assert.deepEqual([r.name, r.note, r.position], ['Extra Hiper', 'bairro', 9]);
    await ok(u.a, [{ op: 'market.update', id: m, note: null }]);
    r = await row('markets', m);
    assert.equal(r.note, null);
    assertError(await apply(u.a, [{ op: 'market.update', id: randomUUID(), name: 'X' }]), 'not_found', 0);
  });

  it('validação: nome 1–40, observação até 80, campos desconhecidos', async () => {
    const id = randomUUID();
    assertError(await apply(u.a, [{ op: 'market.create', id, name: 'x'.repeat(41) }]), 'invalid_input', 0);
    assertError(await apply(u.a, [{ op: 'market.create', id, name: '   ' }]), 'invalid_input', 0);
    assertError(await apply(u.a, [{ op: 'market.create', id, name: 'Ok', note: 'y'.repeat(81) }]), 'invalid_input', 0);
    assertError(await apply(u.a, [{ op: 'market.create', id, name: 'Ok', note: 5 }]), 'invalid_input', 0);
    assertError(await apply(u.a, [{ op: 'market.create', id, name: 'Ok', city: 'SP' }]), 'invalid_input', 0);
    assertError(await apply(u.a, [{ op: 'market.update', id, position: null }]), 'invalid_input', 0);
    await ok(u.a, [{ op: 'market.create', id, name: 'x'.repeat(40), note: 'y'.repeat(80) }]);
  });

  it('teto: 30 mercados por conta (limit_reached); apagar libera espaço', async () => {
    const ids = Array.from({ length: 30 }, () => randomUUID());
    await ok(u.cap, ids.map((id, i) => ({ op: 'market.create', id, name: `Mercado ${i}` })));
    const r = await apply(u.cap, [{ op: 'market.create', id: randomUUID(), name: 'O 31º' }]);
    assertError(r, 'limit_reached', 0);
    assert.equal(r.error.message, 'Você chegou ao limite de 30 mercados.');
    // Reenviar um que já existe não conta.
    await ok(u.cap, [{ op: 'market.create', id: ids[0], name: 'Mercado 0' }]);
    await ok(u.cap, [{ op: 'market.delete', id: ids[0] }, { op: 'market.create', id: randomUUID(), name: 'Novo' }]);
    assert.equal((await rows(db, 'select count(*)::int n from public.markets where owner_id = $1', [u.cap]))[0].n, 30);
  });

  it('market.delete é definitivo e idempotente; listas, compras e preços ficam sem mercado e mantêm market_name', async () => {
    const m = await newMarket(u.a, 'Assaí');
    const { list, purchase } = await buyList(u.a, { market: m, items: [['Arroz', 1, 'pacote', 2500, true]] });
    assert.equal((await row('shopping_lists', list)).market_id, m);
    const p0 = await row('purchases', purchase);
    assert.deepEqual([p0.market_id, p0.market_name], [m, 'Assaí']);
    await ok(u.a, [{ op: 'market.delete', id: m }]);
    await ok(u.a, [{ op: 'market.delete', id: m }]);
    assert.equal(await row('markets', m), undefined);
    assert.equal((await row('shopping_lists', list)).market_id, null);
    const p1 = await row('purchases', purchase);
    assert.deepEqual([p1.market_id, p1.market_name, p1.total_cents, p1.list_name], [null, 'Assaí', p0.total_cents, p0.list_name]);
    const pp = await rows(db, 'select market_name, updated_at = created_at as untouched from public.price_points where purchase_id = $1', [purchase]);
    assert.deepEqual(pp, [{ market_name: 'Assaí', untouched: true }], 'o preço guarda o nome e não é reescrito (QA-30)');
  });
});

describe('mercado da lista e do finalize (D2)', () => {
  it('list.create/update aceitam marketId; null limpa', async () => {
    const m = await newMarket(u.a, 'Pão de Açúcar');
    const m2 = await newMarket(u.a, 'Dia');
    const l = randomUUID();
    await ok(u.a, [{ op: 'list.create', id: l, name: 'Semana', marketId: m }]);
    assert.equal((await row('shopping_lists', l)).market_id, m);
    await ok(u.a, [{ op: 'list.update', id: l, marketId: m2 }]);
    assert.equal((await row('shopping_lists', l)).market_id, m2);
    await ok(u.a, [{ op: 'list.update', id: l, name: 'Semana 2' }]);
    assert.equal((await row('shopping_lists', l)).market_id, m2, 'sem marketId não mexe');
    await ok(u.a, [{ op: 'list.update', id: l, marketId: null }]);
    assert.equal((await row('shopping_lists', l)).market_id, null);
  });

  it('mercado inexistente → not_found; marketId mal formado → invalid_input', async () => {
    assertError(await apply(u.a, [{ op: 'list.create', id: randomUUID(), name: 'X', marketId: randomUUID() }]), 'not_found', 0);
    const l = randomUUID();
    await ok(u.a, [{ op: 'list.create', id: l, name: 'X' }]);
    const r = await apply(u.a, [{ op: 'list.update', id: l, marketId: randomUUID() }]);
    assertError(r, 'not_found', 0);
    assert.equal(r.error.message, 'Mercado não encontrado.');
    assertError(await apply(u.a, [{ op: 'list.update', id: l, marketId: 'mercado-1' }]), 'invalid_input', 0);
  });

  it('finalize: marketId ausente usa o da lista; null fica sem; outro mercado troca só na compra', async () => {
    const m = await newMarket(u.a, 'Carrefour');
    const m2 = await newMarket(u.a, 'Sonda');
    const a = await buyList(u.a, { market: m, items: [['Café', 1, 'pacote', 1890, true]] });
    const pa = await row('purchases', a.purchase);
    assert.deepEqual([pa.market_id, pa.market_name], [m, 'Carrefour']);
    const b = await buyList(u.a, { market: m, finalizeMarket: null, items: [['Café', 1, 'pacote', 1890, true]] });
    const pb = await row('purchases', b.purchase);
    assert.deepEqual([pb.market_id, pb.market_name], [null, null]);
    const c = await buyList(u.a, { market: m, finalizeMarket: m2, items: [['Café', 1, 'pacote', 1790, true]] });
    const pc = await row('purchases', c.purchase);
    assert.deepEqual([pc.market_id, pc.market_name], [m2, 'Sonda']);
    assert.equal((await row('shopping_lists', c.list)).market_id, m, 'a lista continua com o mercado dela');
    const pp = await rows(db, 'select pu.market_id, pp.market_name from public.price_points pp join public.purchases pu on pu.id = pp.purchase_id where pp.purchase_id = $1', [c.purchase]);
    assert.deepEqual(pp, [{ market_id: m2, market_name: 'Sonda' }]);
  });

  it('finalize grava um preço só por item marcado COM preço (sem preço, desmarcado ou na lixeira ficam de fora)', async () => {
    const list = randomUUID();
    const ids = Array.from({ length: 5 }, () => randomUUID());
    const p = randomUUID();
    await ok(u.a, [
      { op: 'list.create', id: list, name: 'Filtro' },
      { op: 'item.create', id: ids[0], listId: list, name: 'Com preço', quantity: 1, unit: 'un', priceCents: 100 },
      { op: 'item.create', id: ids[1], listId: list, name: 'Sem preço', quantity: 1, unit: 'un' },
      { op: 'item.create', id: ids[2], listId: list, name: 'Desmarcado', quantity: 1, unit: 'un', priceCents: 100 },
      { op: 'item.create', id: ids[3], listId: list, name: 'Na lixeira', quantity: 1, unit: 'un', priceCents: 100 },
      { op: 'item.create', id: ids[4], listId: list, name: '...', quantity: 1, unit: 'un', priceCents: 100 },
      { op: 'item.update', id: ids[0], checked: true },
      { op: 'item.update', id: ids[1], checked: true },
      { op: 'item.update', id: ids[3], checked: true },
      { op: 'item.delete', id: ids[3] },
      { op: 'item.update', id: ids[4], checked: true },
      { op: 'list.finalize', id: list, purchaseId: p, reuse: true },
    ]);
    const pp = await rows(db, 'select name from public.price_points where purchase_id = $1', [p]);
    assert.deepEqual(pp, [{ name: 'Com preço' }], 'nome só de pontuação não gera chave');
    const [pu] = await rows(db, 'select finished_at from public.purchases where id = $1', [p]);
    const [b] = await rows(db, 'select bought_at from public.price_points where purchase_id = $1', [p]);
    assert.equal(+b.bought_at, +pu.finished_at, 'bought_at = data da compra');
  });

  it('refinalizar (mesmo purchaseId) não duplica preços', async () => {
    const list = randomUUID();
    const item = randomUUID();
    const p = randomUUID();
    const create = [
      { op: 'list.create', id: list, name: 'Repete' },
      { op: 'item.create', id: item, listId: list, name: 'Leite', quantity: 12, unit: 'un', priceCents: 549 },
    ];
    const fin = [{ op: 'item.update', id: item, checked: true }, { op: 'list.finalize', id: list, purchaseId: p, reuse: true }];
    await ok(u.a, create);
    await ok(u.a, fin);
    await ok(u.a, [...create, ...fin]);
    await ok(u.a, fin);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where purchase_id = $1', [p]))[0].n, 1);
    assert.equal((await rows(db, 'select count(*)::int n from public.purchases where id = $1', [p]))[0].n, 1);
  });

  it('apagar a compra apaga os preços dela (e só os dela)', async () => {
    const x = await buyList(u.a, { items: [['Banana', 1, 'kg', 599, true], ['Maçã', 1, 'kg', 899, true]] });
    const y = await buyList(u.a, { items: [['Banana', 1, 'kg', 649, true]] });
    await ok(u.a, [{ op: 'purchase.delete', id: x.purchase }]);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where purchase_id = $1', [x.purchase]))[0].n, 0);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where purchase_id = $1', [y.purchase]))[0].n, 1);
  });

  it('reuse:false (lista encerrada) mantém compra e preços', async () => {
    const m = await newMarket(u.a, 'Hortifruti');
    const x = await buyList(u.a, { market: m, reuse: false, items: [['Alface', 2, 'un', 300, true]] });
    assert.equal(await row('shopping_lists', x.list), undefined);
    const pp = await rows(db, 'select pp.name, pu.market_id from public.price_points pp join public.purchases pu on pu.id = pp.purchase_id where pp.purchase_id = $1', [x.purchase]);
    assert.deepEqual(pp, [{ name: 'Alface', market_id: m }]);
  });
});

// ===========================================================================
describe('isolamento entre contas', () => {
  it('A não lê mercados nem preços de B', async () => {
    const mb = await newMarket(u.b, 'Mercado da B');
    await buyList(u.b, { market: mb, items: [['Picanha', 1.2, 'kg', 6990, true]] });
    const ma = await asUser(db, u.a, (d) => rows(d, 'select owner_id from public.markets'));
    const pa = await asUser(db, u.a, (d) => rows(d, 'select owner_id from public.price_points'));
    assert.ok(ma.length > 0 && pa.length > 0);
    assert.ok(ma.every((r) => r.owner_id === u.a));
    assert.ok(pa.every((r) => r.owner_id === u.a));
    assert.deepEqual(await asUser(db, u.a, (d) => rows(d, 'select * from public.markets where id = $1', [mb])), []);
  });

  it('A não usa o mercado de B (list.create, list.update, finalize) e não mexe nele', async () => {
    const mb = await newMarket(u.b, 'Só da B');
    assertError(await apply(u.a, [{ op: 'list.create', id: randomUUID(), name: 'X', marketId: mb }]), 'not_found', 0);
    const l = randomUUID();
    const it1 = randomUUID();
    await ok(u.a, [
      { op: 'list.create', id: l, name: 'X' },
      { op: 'item.create', id: it1, listId: l, name: 'Sal', quantity: 1, unit: 'un', priceCents: 300 },
      { op: 'item.update', id: it1, checked: true },
    ]);
    assertError(await apply(u.a, [{ op: 'list.update', id: l, marketId: mb }]), 'not_found', 0);
    assertError(await apply(u.a, [{ op: 'list.finalize', id: l, purchaseId: randomUUID(), reuse: true, marketId: mb }]), 'not_found', 0);
    assertError(await apply(u.a, [{ op: 'market.update', id: mb, name: 'Roubado' }]), 'not_found', 0);
    await ok(u.a, [{ op: 'market.delete', id: mb }]); // idempotente: não acha => nada
    assert.equal((await row('markets', mb)).name, 'Só da B');
    // Criar com o id do mercado de B: o id já existe => forbidden, nada muda.
    assertError(await apply(u.a, [{ op: 'market.create', id: mb, name: 'Meu' }]), 'forbidden', 0);
    assert.equal((await row('markets', mb)).owner_id, u.b);
  });

  it('A não compara com os preços de B: price_summary e item_suggestions só veem o próprio dono', async () => {
    const mb = await newMarket(u.b, 'Atacado B');
    await buyList(u.b, { market: mb, items: [['Whisky Raro', 1, 'un', 25000, true]] });
    assert.equal((await summary(u.b, ['whisky raro'])).length, 1);
    assert.deepEqual(await summary(u.a, ['whisky raro']), []);
    assert.equal((await suggest(u.b, 'whis')).length, 1);
    assert.deepEqual(await suggest(u.a, 'whis'), []);
    // Item que os dois compram: A só vê o próprio preço e o próprio mercado.
    const ma = await newMarket(u.a, 'Atacado A');
    await buyList(u.a, { market: ma, items: [['Açúcar Cristal', 5, 'kg', 499, true]] });
    await buyList(u.b, { market: mb, items: [['Açúcar Cristal', 5, 'kg', 1, true]] });
    const [s] = await summary(u.a, ['acucar cristal']);
    assert.equal(s.last.unit_price_cents, 499);
    assert.deepEqual(s.markets.map((/** @type {any} */ x) => x.market_id), [ma]);
    assert.ok(!JSON.stringify(s).includes(mb));
  });

  it('o admin ativo recebe 0 linhas e [] (nenhuma política usa is_admin)', async () => {
    for (const t of ['markets', 'price_points']) {
      assert.deepEqual(await asUser(db, u.admin, (d) => rows(d, `select * from public.${t}`)), [], t);
    }
    assert.deepEqual(await summary(u.admin, ['picanha', 'whisky raro']), []);
    assert.deepEqual(await suggest(u.admin, 'pi'), []);
    const pol = await rows(db, `select policyname, qual, with_check from pg_policies where tablename in ('markets', 'price_points')`);
    assert.equal(pol.length, 6);
    for (const p of pol) assert.doesNotMatch(`${p.qual} ${p.with_check}`, /is_admin/, p.policyname);
  });

  it('conta pendente, desativada ou com senha provisória recebe 0 linhas e []; a RPC recusa', async () => {
    const m = await newMarket(u.a, 'Antes de bloquear');
    await buyList(u.a, { market: m, items: [['Mel', 1, 'un', 2500, true]] });
    for (const who of [u.pending, u.disabled]) {
      for (const t of ['markets', 'price_points']) assert.deepEqual(await asUser(db, who, (d) => rows(d, `select * from public.${t}`)), []);
      assert.deepEqual(await summary(who, ['mel']), []);
      assert.deepEqual(await suggest(who, 'mel'), []);
      assertError(await apply(who, [{ op: 'market.create', id: randomUUID(), name: 'X' }]), 'forbidden', null);
    }
    await db.query('update public.profiles set must_change_password = true where id = $1', [u.a]);
    try {
      assert.deepEqual(await asUser(db, u.a, (d) => rows(d, 'select * from public.markets')), []);
      assert.deepEqual(await summary(u.a, ['mel']), []);
      assert.deepEqual(await suggest(u.a, 'mel'), []);
    } finally {
      await db.query('update public.profiles set must_change_password = false where id = $1', [u.a]);
    }
    assert.equal((await summary(u.a, ['mel'])).length, 1);
  });

  it('anônimo não lê as tabelas nem executa as RPCs e os auxiliares novos', async () => {
    for (const t of ['markets', 'price_points']) {
      await assert.rejects(asAnon(db, (d) => d.query(`select * from public.${t}`)), /permission denied/, t);
    }
    await assert.rejects(asAnon(db, (d) => d.query(`select public.price_summary(array['x'])`)), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query(`select public.item_suggestions('x')`)), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query(`select app_private.item_key('x')`)), /permission denied/);
    await assert.rejects(asService(db, (d) => d.query(`select public.price_summary(array['x'])`)), /permission denied/);
  });
});

describe('escrita direta é recusada', () => {
  it('authenticated não escreve em markets nem em price_points fora da RPC, nem nos próprios dados', async () => {
    const m = await newMarket(u.a, 'Direto');
    const { purchase } = await buyList(u.a, { market: m, items: [['Farinha', 1, 'kg', 650, true]] });
    const [pp] = await rows(db, 'select id from public.price_points where purchase_id = $1', [purchase]);
    const attempts = [
      ['insert into public.markets (id, owner_id, name) values (gen_random_uuid(), $1, \'x\')', [u.a], /escrita direta/],
      ['update public.markets set name = \'x\' where id = $1', [m], /escrita direta/],
      ['delete from public.markets where id = $1', [m], /escrita direta/],
      [`insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
        values ($1, $2, 'x', 'x', 'un', 'un', 1, 1, now())`, [u.a, purchase], /escrita direta/],
      ['update public.price_points set unit_price_cents = 1 where id = $1', [pp.id], /permission denied/],
      ['delete from public.price_points where id = $1', [pp.id], /permission denied/],
      ['update public.shopping_lists set market_id = null where owner_id = $1', [u.a], /escrita direta/],
    ];
    for (const [sql, params, re] of attempts) {
      await assert.rejects(
        asUser(db, u.a, (d) => d.query(/** @type {string} */ (sql), /** @type {any[]} */ (params))),
        /** @type {RegExp} */ (re),
        /** @type {string} */ (sql),
      );
    }
    assert.equal((await row('markets', m)).name, 'Direto');
    assert.equal(Number((await row('price_points', pp.id)).unit_price_cents), 650);
  });

  it('service_role só lê (exportação)', async () => {
    await assert.rejects(
      asService(db, (d) => d.query(`insert into public.markets (id, owner_id, name) values (gen_random_uuid(), $1, 'x')`, [u.a])),
      /permission denied/,
    );
    const r = await asService(db, (d) => rows(d, 'select count(*)::int n from public.price_points where owner_id = $1', [u.a]));
    assert.ok(r[0].n >= 1);
  });

  it('price_points é imutável até para o superusuário, sem exceção; em purchases só a FK do mercado apagado zera market_id', async () => {
    const m = await newMarket(u.a, 'Imutável');
    const { purchase } = await buyList(u.a, { market: m, items: [['Sabão', 1, 'un', 1200, true]] });
    const [pp] = await rows(db, 'select id from public.price_points where purchase_id = $1', [purchase]);
    await assert.rejects(db.query('update public.price_points set unit_price_cents = 1 where id = $1', [pp.id]), /imutáve/);
    await assert.rejects(db.query('update public.price_points set market_name = null where id = $1', [pp.id]), /imutáve/);
    // (0016, QA-30: a coluna saiu.)
    assert.deepEqual(await rows(db, `select 1 from information_schema.columns where table_name = 'price_points' and column_name = 'market_id'`), []);
    await assert.rejects(db.query('update public.purchases set market_name = $2 where id = $1', [purchase, 'Outro']), /imutável/);
    await assert.rejects(db.query('update public.purchases set market_id = null, total_cents = 1 where id = $1', [purchase]), /imutável/);
  });

  it('o mercado é sempre do mesmo dono, até para o superusuário (FK composta)', async () => {
    const ma = await newMarket(u.a, 'Da A');
    const lb = randomUUID();
    await ok(u.b, [{ op: 'list.create', id: lb, name: 'Lista da B' }]);
    await assert.rejects(db.query('update public.shopping_lists set market_id = $2 where id = $1', [lb, ma]), /foreign key|violates/);
    const { purchase } = await buyList(u.b, { items: [['Uva', 1, 'kg', 1000, true]] });
    // A compra de B também não aponta para o mercado de A.
    await assert.rejects(
      db.query(
        `insert into public.purchases (id, owner_id, list_name, total_cents, items, market_id) values (gen_random_uuid(), $1, 'X', 0, '[]', $2)`,
        [u.b, ma],
      ),
      /foreign key|violates/,
    );
    // O preço não aponta para a compra de outro dono (e o mercado dele vem da compra).
    await assert.rejects(
      db.query(
        `insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
         values ($1, $2, 'Uva', 'uva', 'kg', 'kg', 1, 1000, now())`,
        [u.a, purchase],
      ),
      /foreign key|violates/,
    );
    // E a chave/unidade-base precisam bater com o nome/unidade.
    await assert.rejects(
      db.query(
        `insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
         values ($1, $2, 'Uva', 'UVA', 'g', 'g', 1, 1000, now())`,
        [u.b, purchase],
      ),
      /check constraint/,
    );
  });
});

// ===========================================================================
describe('price_summary (D4/D6)', () => {
  it('último preço geral e por mercado, separado por unidade-base', async () => {
    const m1 = await newMarket(u.sum, 'Mercado 1');
    const m2 = await newMarket(u.sum, 'Mercado 2');
    await buyList(u.sum, { market: m1, items: [['Café Pilão', 1, 'pacote', 1890, true], ['Tomate', 1, 'kg', 899, true]] });
    await buyList(u.sum, { market: m2, items: [['CAFÉ PILÃO', 2, 'pacote', 1750, true], ['Tomate', 500, 'g', 1, true]] });
    await buyList(u.sum, { market: m1, items: [['cafe pilão', 1, 'pacote', 1990, true]] });
    await buyList(u.sum, { market: null, items: [['Tomate', 1, 'un', 150, true]] });
    const r = await summary(u.sum, ['cafe pilao', 'tomate', 'nunca comprei']);
    assert.deepEqual(r.map((/** @type {any} */ x) => [x.name_key, x.base_unit]), [['cafe pilao', 'pacote'], ['tomate', 'kg'], ['tomate', 'un']]);
    const [cafe, tomateKg, tomateUn] = r;
    assert.deepEqual(
      { ...cafe.last, bought_at: undefined },
      { unit_price_cents: 1990, market_id: m1, market_name: 'Mercado 1', bought_at: undefined, unit: 'pacote' },
    );
    assert.deepEqual(
      cafe.markets.map((/** @type {any} */ x) => [x.market_id, x.market_name, x.unit_price_cents]),
      [[m1, 'Mercado 1', 1990], [m2, 'Mercado 2', 1750]],
    );
    // 500 g a 1 centavo/g => R$ 10,00/kg no Mercado 2 (mais recente que o kg do Mercado 1).
    assert.deepEqual([tomateKg.last.unit_price_cents, tomateKg.last.unit, tomateKg.last.market_id], [1000, 'g', m2]);
    assert.deepEqual(tomateKg.markets.map((/** @type {any} */ x) => [x.market_id, x.unit_price_cents]), [[m2, 1000], [m1, 899]]);
    // Sem mercado: entra no "último geral", não na lista por mercado.
    assert.deepEqual([tomateUn.last.market_id, tomateUn.last.market_name, tomateUn.markets], [null, null, []]);
    for (const k of ['unit_price_cents', 'market_id', 'market_name', 'bought_at']) assert.ok(k in cafe.markets[0], k);
  });

  it('mercado renomeado aparece com o nome atual; apagado, com o retrato', async () => {
    const m = await newMarket(u.sum, 'Nome Antigo');
    await buyList(u.sum, { market: m, items: [['Detergente', 1, 'un', 299, true]] });
    await ok(u.sum, [{ op: 'market.update', id: m, name: 'Nome Novo' }]);
    let [s] = await summary(u.sum, ['detergente']);
    assert.equal(s.last.market_name, 'Nome Novo');
    await ok(u.sum, [{ op: 'market.delete', id: m }]);
    [s] = await summary(u.sum, ['detergente']);
    assert.deepEqual([s.last.market_id, s.last.market_name, s.markets], [null, 'Nome Antigo', []]);
  });

  it('chave inválida é ignorada; repetida conta uma vez; null → []', async () => {
    await buyList(u.sum, { items: [['Feijão Preto', 1, 'kg', 899, true]] });
    const r = await summary(u.sum, ['Feijão Preto', ' feijao preto', 'feijao preto.', '', 'x'.repeat(81), 'feijao preto', 'feijao preto']);
    assert.deepEqual(r.map((/** @type {any} */ x) => x.name_key), ['feijao preto']);
    assert.deepEqual(await summary(u.sum, null), []);
    assert.deepEqual(await summary(u.sum, []), []);
    assert.deepEqual(await summary(u.sum, [null, 'feijao%', "feijao' or '1'='1"]), []);
  });

  it('no máximo 300 chaves: 300 passa, 301 dá erro 22023 (HTTP 400 no PostgREST)', async () => {
    const keys = Array.from({ length: 300 }, (_, i) => `produto ${i}`);
    assert.deepEqual(await summary(u.sum, keys), []);
    await assert.rejects(summary(u.sum, [...keys, 'mais um']), (/** @type {any} */ e) => e.code === '22023' && /300 chaves/.test(e.message));
  });
});

describe('item_suggestions (D7)', () => {
  it('até 8 nomes pelo prefixo normalizado, mais vezes comprados primeiro, depois recência; grafia e unidade mais recentes', async () => {
    const names = ['Café Pilão', 'Café Melitta', 'Cafeteira', 'Calabresa', 'Caldo Knorr', 'Camarão', 'Canela', 'Capim', 'Caqui', 'Feijão'];
    await buyList(u.sug, { items: names.map((n) => /** @type {[string, number, string, number, boolean]} */ ([n, 1, 'un', 100, true])) });
    await buyList(u.sug, { items: [['café pilão', 500, 'g', 4, true], ['CALABRESA', 1, 'kg', 2990, true]] });
    await buyList(u.sug, { items: [['CAFÉ  PILÃO', 1, 'pacote', 1990, true]] });
    const r = await suggest(u.sug, 'CA');
    assert.equal(r.length, 8);
    assert.deepEqual(r[0], { name: 'CAFÉ  PILÃO'.replace('  ', ' '), unit: 'pacote', times: 3, last_bought_at: r[0].last_bought_at });
    assert.deepEqual([r[1].name, r[1].unit, r[1].times], ['CALABRESA', 'kg', 2]);
    assert.ok(r.slice(2).every((/** @type {any} */ x) => x.times === 1));
    assert.ok(!r.some((/** @type {any} */ x) => x.name === 'Feijão'));
    assert.deepEqual((await suggest(u.sug, ' café p')).map((/** @type {any} */ x) => x.name), ['CAFÉ PILÃO']);
    assert.deepEqual((await suggest(u.sug, 'Cafe')).map((/** @type {any} */ x) => x.name).sort(), ['CAFÉ PILÃO', 'Café Melitta', 'Cafeteira'].sort());
  });

  it('% e _ do texto não são curinga; prefixo que normaliza para vazio → []', async () => {
    await buyList(u.sug, { items: [['Leite 50% desnatado', 1, 'un', 500, true], ['Sabao_liquido', 1, 'un', 900, true]] });
    assert.deepEqual(await suggest(u.sug, '%'), []);
    assert.deepEqual(await suggest(u.sug, '_'), []);
    // "c%": o % da ponta sai e sobra o prefixo "c" (não é curinga, é pontuação de ponta).
    assert.ok((await suggest(u.sug, 'c%')).every((/** @type {any} */ x) => x.name.toLowerCase().startsWith('c')));
    assert.deepEqual((await suggest(u.sug, 'leite 50%')).map((/** @type {any} */ x) => x.name), ['Leite 50% desnatado']);
    assert.deepEqual((await suggest(u.sug, 'sabao_l')).map((/** @type {any} */ x) => x.name), ['Sabao_liquido']);
    assert.deepEqual(await suggest(u.sug, 'sabao%l'), []);
    assert.deepEqual(await suggest(u.sug, '...'), []);
  });

  it('prefixo de 1 a 40 caracteres: 0 ou 41 dão erro 22023', async () => {
    for (const bad of ['', 'x'.repeat(41), null]) {
      await assert.rejects(suggest(u.sug, bad), (/** @type {any} */ e) => e.code === '22023', String(bad));
    }
    assert.deepEqual(await suggest(u.sug, 'x'.repeat(40)), []);
    assert.deepEqual(await suggest(u.sug, 'z'), []);
  });
});

// ===========================================================================
describe('orçamento de 3000 linhas com os preços (QA-18 + Parte 3)', () => {
  it('as linhas de price_points contam: 9 × 301 + finalize de 300 itens com preço estoura no finalize', async () => {
    // 9 listas, cada uma com uma sublista de 300 itens (2700 itens), e uma 10ª com 300 itens marcados com preço.
    const lists = Array.from({ length: 10 }, () => ({ list: randomUUID(), section: randomUUID() }));
    for (const l of lists) {
      await ok(u.budget, [{ op: 'list.create', id: l.list, name: 'L' }, { op: 'section.create', id: l.section, listId: l.list, name: 'S' }]);
      for (let k = 0; k < 2; k++) {
        await ok(u.budget, Array.from({ length: 150 }, (_, i) => ({
          op: 'item.create', id: randomUUID(), listId: l.list, sectionId: l.section, name: `Item ${k * 150 + i}`, quantity: 1, unit: 'un', priceCents: 100,
        })));
      }
    }
    const last = lists[9];
    await db.query('update public.list_items set checked = true where list_id = $1', [last.list]);
    const ops = [
      ...lists.slice(0, 9).map((l) => ({ op: 'section.delete', id: l.section })),
      { op: 'list.finalize', id: last.list, purchaseId: randomUUID(), reuse: false },
    ];
    // 9 × 301 = 2709; finalize = 1 compra + 300 preços + 1 lista = 302 => 3011 > 3000.
    // Sem contar os preços seriam 2711 e o lote passaria.
    const r = await apply(u.budget, ops);
    assertError(r, 'batch_too_large', 9);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where owner_id = $1', [u.budget]))[0].n, 0, 'nada aplicado');
    // Em dois lotes, passa.
    await ok(u.budget, ops.slice(0, 9));
    await ok(u.budget, ops.slice(9));
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where owner_id = $1', [u.budget]))[0].n, 300);
  });
});

// ===========================================================================
describe('desempenho com 150 mil price_points', () => {
  it('price_summary (300 chaves) e item_suggestions respondem rápido', { timeout: 300000 }, async () => {
    // Carga direta como superusuário: 500 compras × 300 preços, 2000 nomes, 30 mercados.
    await db.exec(`
      insert into public.markets (id, owner_id, name, position)
        select gen_random_uuid(), '${u.perf}', 'Mercado ' || g, g from generate_series(1, 30) g;
      insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items, market_id, market_name)
        select gen_random_uuid(), '${u.perf}', 'Compra ' || g, now() - (g || ' hours')::interval, 0, '[]', m.id, m.name
          from generate_series(1, 500) g
          join lateral (select id, name from public.markets where owner_id = '${u.perf}' order by position offset (g % 30) limit 1) m on true;
      insert into public.price_points (owner_id, purchase_id, market_name, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
        select '${u.perf}', p.id, p.market_name, 'Produto ' || n, 'produto ' || n, 'kg', 'kg', 1, 100 + n, p.finished_at
          from (select id, finished_at, market_name, row_number() over (order by finished_at) rn from public.purchases where owner_id = '${u.perf}') p
          cross join generate_series(1, 300) s
          cross join lateral (select ((p.rn * 7 + s * 13) % 2000) as n) nn;
      analyze public.price_points;
    `);
    const [{ n }] = await rows(db, 'select count(*)::int n from public.price_points where owner_id = $1', [u.perf]);
    assert.equal(n, 150000);
    const keys = Array.from({ length: 300 }, (_, i) => `produto ${i * 6}`);
    await summary(u.perf, keys); // aquece
    let t = performance.now();
    const s = await summary(u.perf, keys);
    const tSummary = performance.now() - t;
    assert.equal(s.length, 300);
    assert.ok(s.every((/** @type {any} */ x) => x.markets.length > 0 && x.markets.length <= 30));
    await suggest(u.perf, 'produto 1');
    t = performance.now();
    const g = await suggest(u.perf, 'produto 1');
    const tSuggest = performance.now() - t;
    assert.equal(g.length, 8);
    t = performance.now();
    await suggest(u.perf, 'p');
    const tSuggestWide = performance.now() - t;
    t = performance.now();
    await suggest(u.perf, 'produto 12');
    const tSuggestNarrow = performance.now() - t;
    // (Pior caso sintético: os 2000 nomes começam com "produto"; "produto 1" casa 1111 nomes / ~83 mil linhas.)
    console.log(`# desempenho (PGlite, 150 mil price_points): price_summary 300 chaves = ${tSummary.toFixed(0)} ms; item_suggestions "produto 12" (111 nomes) = ${tSuggestNarrow.toFixed(0)} ms, "produto 1" (1111 nomes) = ${tSuggest.toFixed(0)} ms, "p" (casa tudo) = ${tSuggestWide.toFixed(0)} ms`);
    // Referência do plano: < 200 ms no PGlite. Teto folgado aqui para não oscilar em máquina lenta.
    assert.ok(tSummary < 2000, `price_summary ${tSummary} ms`);
    assert.ok(tSuggest < 2000, `item_suggestions ${tSuggest} ms`);
  });
});

// ===========================================================================
describe('correções da revisão de QA da Parte 3 (0016)', () => {
  it('[QA-30] apagar um mercado com 150 mil preços pagos não reescreve preço nenhum e fica bem abaixo do statement_timeout', { timeout: 300000 }, async () => {
    const H = await createUser(db, 'apaga.mercado', { status: 'active' });
    const M = await newMarket(H, 'Favorito');
    const L = randomUUID();
    await ok(H, [{ op: 'list.create', id: L, name: 'Semana', marketId: M }]);
    await db.exec(`
      insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items, market_id, market_name)
        select gen_random_uuid(), '${H}', 'C' || g, now() - (g || ' hours')::interval, 0, '[]', '${M}', 'Favorito' from generate_series(1, 500) g;
      insert into public.price_points (owner_id, purchase_id, market_name, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at, created_at, updated_at)
        select '${H}', p.id, 'Favorito', 'p' || s, 'p' || s, 'un', 'un', 1, 100, p.finished_at, p.finished_at, p.finished_at
          from public.purchases p cross join generate_series(1, 300) s where p.owner_id = '${H}';
      analyze public.price_points; analyze public.purchases;`);
    assert.equal((await rows(db, 'select count(*)::int n from public.price_points where owner_id = $1', [H]))[0].n, 150000);
    const t0 = performance.now();
    const r = await apply(H, [{ op: 'market.delete', id: M }]);
    const ms = performance.now() - t0;
    console.log(`# QA-30 (PGlite): market.delete com 500 compras e 150 mil preços pagos = ${ms.toFixed(0)} ms (antes da 0016: ~17,5 s)`);
    assert.deepEqual(r, { ok: true, applied: 1 });
    // statement_timeout de authenticated no Supabase: 8 s. O PGlite não o aplica; medimos.
    assert.ok(ms < 2000, `market.delete levou ${ms} ms`);
    const [{ n }] = await rows(db, `select count(*)::int n from public.price_points where owner_id = $1 and updated_at > now() - interval '1 hour'`, [H]);
    assert.equal(n, 0, 'nenhum preço pago é reescrito');
    const [c] = await rows(db, `select count(*) filter (where market_id is null and market_name = 'Favorito')::int ok from public.purchases where owner_id = $1`, [H]);
    assert.equal(c.ok, 500);
    assert.equal((await row('shopping_lists', L)).market_id, null);
    // price_summary continua dando o market_name do retrato, sem market_id.
    const [s] = await summary(H, ['p1']);
    assert.deepEqual([s.last.market_id, s.last.market_name, s.markets], [null, 'Favorito', []]);
  });

  it('[QA-30] market.delete conta no orçamento as listas e compras que a FK zera', async () => {
    const H = await createUser(db, 'apaga.orcamento', { status: 'active' });
    const M = await newMarket(H, 'Usado');
    // 9 listas com uma sublista de 300 itens cada (carga direta) e 300 compras no mercado M.
    const sections = [];
    for (let k = 0; k < 9; k++) {
      const l = randomUUID();
      const s = randomUUID();
      sections.push(s);
      await ok(H, [{ op: 'list.create', id: l, name: `L${k}` }, { op: 'section.create', id: s, listId: l, name: 'S' }]);
      await db.query(
        `insert into public.list_items (id, owner_id, list_id, section_id, name, quantity, unit)
           select gen_random_uuid(), $1, $2, $3, 'Item ' || g, 1, 'un' from generate_series(1, 300) g`,
        [H, l, s],
      );
    }
    await db.query(
      `insert into public.purchases (id, owner_id, list_name, total_cents, items, market_id, market_name)
         select gen_random_uuid(), $1, 'C' || g, 0, '[]', $2, 'Usado' from generate_series(1, 300) g`,
      [H, M],
    );
    const ops = [...sections.map((id) => ({ op: 'section.delete', id })), { op: 'market.delete', id: M }];
    // 9 × 301 = 2709; market.delete = 1 + 300 compras => 3010 > 3000. Antes da 0016 contava 1 (2710).
    assertError(await apply(H, ops), 'batch_too_large', 9);
    assert.ok(await row('markets', M), 'nada aplicado');
    await ok(H, ops.slice(0, 9));
    await ok(H, ops.slice(9));
    assert.equal(await row('markets', M), undefined);
  });

  it('[QA-31] a 0016 recalcula as chaves já gravadas com invisíveis (e tira o preço que fica sem chave)', async () => {
    // Banco só até a 0015, com preços gravados pela item_key antiga; depois aplica a 0016.
    const { PGlite } = await import('@electric-sql/pglite');
    const { dirname, join } = await import('node:path');
    const { fileURLToPath } = await import('node:url');
    const { migrationFiles } = await import('./support/db.mjs');
    const here = dirname(fileURLToPath(import.meta.url));
    const old = new PGlite();
    await old.exec(readFileSync(join(here, 'support', 'supabase-stub.sql'), 'utf8'));
    const files = migrationFiles();
    for (const f of files.filter((x) => x < '0016')) await old.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
    const who = await createUser(old, 'antiga', { status: 'active' });
    await old.exec(`
      insert into public.purchases (id, owner_id, list_name, total_cents, items)
        values ('00000000-0000-4000-8000-000000000001', '${who}', 'C', 0, '[]');
      insert into public.price_points (owner_id, purchase_id, name, name_key, unit, base_unit, quantity, unit_price_cents, bought_at)
        values ('${who}', '00000000-0000-4000-8000-000000000001', E'Arroz\\u200e', app_private.item_key(E'Arroz\\u200e'), 'un', 'un', 1, 100, now()),
               ('${who}', '00000000-0000-4000-8000-000000000001', E'\\u200f', app_private.item_key(E'\\u200f'), 'un', 'un', 1, 100, now()),
               ('${who}', '00000000-0000-4000-8000-000000000001', 'Feijão', 'feijao', 'un', 'un', 1, 100, now());`);
    const before = await rows(old, 'select name_key from public.price_points order by name_key');
    assert.deepEqual(before.map((r) => r.name_key), ['arroz\u200e', 'feijao', '\u200f']);
    for (const f of files.filter((x) => x >= '0016')) await old.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
    const after = await rows(old, 'select name, name_key from public.price_points order by name_key');
    assert.deepEqual(after.map((r) => r.name_key), ['arroz', 'feijao']);
    // E a guarda voltou: imutável de novo.
    await assert.rejects(old.query(`update public.price_points set unit_price_cents = 1`), /imutáve/);
    await old.close();
  });

  it('[QA-31] invisíveis de direção/formatação e as pontas novas não mudam a chave (finalize, resumo e sugestão)', async () => {
    const H = await createUser(db, 'invisiveis', { status: 'active' });
    await buyList(H, { items: [['Arroz\u200e', 1, 'pacote', 2500, true], ['\u2066Feijão\u2069', 1, 'kg', 899, true], ['„Leite‚', 1, 'un', 500, true]] });
    const keys = (await rows(db, 'select name_key from public.price_points where owner_id = $1 order by 1', [H])).map((r) => r.name_key);
    assert.deepEqual(keys, ['arroz', 'feijao', 'leite']);
    assert.equal((await summary(H, ['arroz'])).length, 1);
    // 0018 (QA-39): o nome também é gravado sem as marcas de direção.
    assert.deepEqual((await suggest(H, '\u200farr')).map((/** @type {any} */ x) => x.name), ['Arroz']);
  });

  it('[QA-32] nome da lista, do item e do mercado e a observação juntam NBSP e U+2003 como espaço', async () => {
    const H = await createUser(db, 'espacos', { status: 'active' });
    const m = randomUUID();
    const l = randomUUID();
    const i = randomUUID();
    await ok(H, [
      { op: 'market.create', id: m, name: '\u00a0Atacado\u2003\u2003Sul\u00a0', note: '\u2003perto\u00a0\u00a0do\u2003metrô\u00a0' },
      { op: 'list.create', id: l, name: 'Feira\u00a0do\u2003sábado' },
      { op: 'item.create', id: i, listId: l, name: 'Pão\u2003\u00a0francês', quantity: 1, unit: 'un' },
    ]);
    const mk = await row('markets', m);
    assert.deepEqual([mk.name, mk.note], ['Atacado Sul', 'perto do metrô']);
    assert.equal((await row('shopping_lists', l)).name, 'Feira do sábado');
    assert.equal((await row('list_items', i)).name, 'Pão francês');
    // Só espaços Unicode: nome vazio => invalid_input; observação vazia => null.
    assertError(await apply(H, [{ op: 'list.create', id: randomUUID(), name: '\u00a0\u2003' }]), 'invalid_input', 0);
    await ok(H, [{ op: 'market.update', id: m, note: '\u00a0\u2003' }]);
    assert.equal((await row('markets', m)).note, null);
    const src = await rows(db, `select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                 where n.nspname = 'app_private' and p.proname in ('lo_name', 'lo_note', 'item_key')`);
    assert.equal(src.length, 3);
    for (const f of src) assert.doesNotMatch(f.prosrc, /\\s/, f.proname);
  });
});
