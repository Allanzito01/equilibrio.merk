// @ts-check
// 0020 · Itens "em falta" ("Não tem no mercado"): list_items.unavailable e a op
// item.set_unavailable {id, value} (dono e comprador do link); invariantes com o
// "pego"; list.finalize (retrato, total, price_points); reaproveitar; export.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
const db = await createDb();
const u = {
  a: await createUser(db, 'dona.falta', { status: 'active' }),
  b: await createUser(db, 'outra.falta', { status: 'active' }),
};

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}
/** @param {string} who @param {unknown} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}
/** @param {string} who @param {unknown} ops @param {string} code */
async function fails(who, ops, code) {
  const r = await apply(who, ops);
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
  return r;
}
/** Lista com uma sublista e itens; devolve os ids. @param {string} who @param {Array<[string, number|null]>} items nome e preço */
async function newList(who, items) {
  const list = randomUUID();
  const section = randomUUID();
  const ids = items.map(() => randomUUID());
  await ok(who, [
    { op: 'list.create', id: list, name: 'Mercado' },
    { op: 'section.create', id: section, listId: list, name: 'Frios' },
    ...items.map(([name, price], i) => ({
      op: 'item.create', id: ids[i], listId: list, sectionId: section, name, quantity: 2, unit: 'un',
      ...(price === null ? {} : { priceCents: price }),
    })),
  ]);
  return { list, section, items: ids };
}
/** @param {string} id */
const state = async (id) => (await rows(db, 'select checked, unavailable, price_cents, updated_at from public.list_items where id = $1', [id]))[0];
const setU = (/** @type {string} */ id, /** @type {unknown} */ value) => ({ op: 'item.set_unavailable', id, value });

describe('item.set_unavailable (dono)', () => {
  it('marca em falta (desmarcando o pego) e volta a pendente; repetir não grava nada', async () => {
    const l = await newList(u.a, [['Queijo', 1500]]);
    const [q] = l.items;
    await ok(u.a, [{ op: 'item.update', id: q, checked: true }]);
    await ok(u.a, [setU(q, true)]);
    const s1 = await state(q);
    assert.deepEqual([s1.checked, s1.unavailable, s1.price_cents], [false, true, 1500], 'o preço fica; só não conta');
    await ok(u.a, [setU(q, true)]);
    assert.deepEqual((await state(q)).updated_at, s1.updated_at, 'idempotente: reenvio da fila não grava');
    await ok(u.a, [setU(q, false)]);
    assert.deepEqual([(await state(q)).checked, (await state(q)).unavailable], [false, false]);
    await ok(u.a, [setU(q, false)]);
  });

  it('recusa value que não é booleano, campo desconhecido, item inexistente, de outra conta ou de lista na lixeira', async () => {
    const l = await newList(u.a, [['Presunto', null]]);
    const [p] = l.items;
    for (const v of ['true', 1, null]) await fails(u.a, [setU(p, v)], 'invalid_input');
    await fails(u.a, [{ op: 'item.set_unavailable', id: p }], 'invalid_input');
    await fails(u.a, [{ op: 'item.set_unavailable', id: p, value: true, checked: true }], 'invalid_input');
    await fails(u.a, [setU(randomUUID(), true)], 'not_found');
    await fails(u.b, [setU(p, true)], 'not_found');
    assert.equal((await state(p)).unavailable, false, 'a outra conta não mexeu');
    await ok(u.a, [{ op: 'list.delete', id: l.list }]);
    await fails(u.a, [setU(p, true)], 'not_found');
  });

  it('o lote inteiro é desfeito se uma op falha; escrita direta segue barrada pelo list_guard', async () => {
    const l = await newList(u.a, [['Salame', null]]);
    const [s] = l.items;
    const r = await fails(u.a, [setU(s, true), setU(randomUUID(), true)], 'not_found');
    assert.equal(r.error.opIndex, 1);
    assert.equal((await state(s)).unavailable, false);
    await assert.rejects(asUser(db, u.a, (d) => d.query('update public.list_items set unavailable = true where id = $1', [s])), /escrita direta/);
    await assert.rejects(asAnon(db, (d) => d.query(`select public.apply_list_ops('[]'::jsonb)`)), /permission denied/);
  });
});

describe('invariantes com o "pego"', () => {
  it('item.update checked=true limpa o em falta; outros campos e checked=false não mexem', async () => {
    const l = await newList(u.a, [['Mussarela', null]]);
    const [m] = l.items;
    await ok(u.a, [setU(m, true)]);
    await ok(u.a, [{ op: 'item.update', id: m, priceCents: 999, name: 'Mussarela fatiada', checked: false }]);
    assert.deepEqual([(await state(m)).checked, (await state(m)).unavailable], [false, true]);
    await ok(u.a, [{ op: 'item.update', id: m, checked: true }]);
    assert.deepEqual([(await state(m)).checked, (await state(m)).unavailable], [true, false]);
    // No mesmo lote: em falta e depois pego => fica pego.
    await ok(u.a, [setU(m, true), { op: 'item.update', id: m, checked: true }]);
    assert.deepEqual([(await state(m)).checked, (await state(m)).unavailable], [true, false]);
  });

  it('a CHECK barra pego e em falta juntos, até para o superusuário', async () => {
    const l = await newList(u.a, [['Ricota', null]]);
    await assert.rejects(
      db.query('update public.list_items set checked = true, unavailable = true where id = $1', [l.items[0]]),
      /list_items_unavailable_check/,
    );
  });
});

describe('list.finalize e reaproveitar', () => {
  it('o retrato traz o em falta sem preço; total e price_points só dos pegos', async () => {
    const l = await newList(u.a, [['Queijo prato', 1000], ['Peito de peru', 500], ['Requeijão', 700]]);
    const [qp, pp, rq] = l.items;
    await ok(u.a, [{ op: 'item.update', id: qp, checked: true }, setU(pp, true)]); // requeijão fica pendente
    const purchase = randomUUID();
    await ok(u.a, [{ op: 'list.finalize', id: l.list, purchaseId: purchase, reuse: true }]);
    const [p] = await rows(db, 'select total_cents, items from public.purchases where id = $1', [purchase]);
    assert.equal(p.total_cents, 2000);
    assert.deepEqual(p.items.map((/** @type {any} */ i) => [i.name, i.price_cents, i.line_cents, i.unavailable]), [
      ['Queijo prato', 1000, 2000, false],
      ['Peito de peru', null, null, true],
    ]);
    assert.equal(p.items[1].section, 'Frios');
    assert.equal(p.items[1].quantity, 2);
    const pts = await rows(db, 'select name from public.price_points where purchase_id = $1', [purchase]);
    assert.deepEqual(pts.map((x) => x.name), ['Queijo prato']);
    // Reaproveitar: tudo volta a pendente, sem preço e sem em falta.
    for (const id of [qp, pp, rq]) {
      const s = await state(id);
      assert.deepEqual([s.checked, s.unavailable, s.price_cents], [false, false, null], id);
    }
  });

  it('só itens em falta (nenhum pego) => nothing_checked; encerrar leva o em falta para o histórico', async () => {
    const l = await newList(u.a, [['Patê', 300], ['Azeitona', 400]]);
    const [pt, az] = l.items;
    await ok(u.a, [setU(pt, true)]);
    await fails(u.a, [{ op: 'list.finalize', id: l.list, purchaseId: randomUUID(), reuse: false }], 'nothing_checked');
    await ok(u.a, [{ op: 'item.update', id: az, checked: true }]);
    const purchase = randomUUID();
    await ok(u.a, [{ op: 'list.finalize', id: l.list, purchaseId: purchase, reuse: false }]);
    const [p] = await rows(db, 'select total_cents, items from public.purchases where id = $1', [purchase]);
    assert.equal(p.total_cents, 800);
    assert.deepEqual(p.items.map((/** @type {any} */ i) => [i.name, i.unavailable]), [['Patê', true], ['Azeitona', false]]);
    assert.deepEqual(await rows(db, 'select 1 from public.shopping_lists where id = $1', [l.list]), []);
  });

  it('item em falta na lixeira não entra no retrato', async () => {
    const l = await newList(u.a, [['Copa', 100], ['Lombo', 200]]);
    const [c, lo] = l.items;
    await ok(u.a, [setU(c, true), { op: 'item.delete', id: c }, { op: 'item.update', id: lo, checked: true }]);
    const purchase = randomUUID();
    await ok(u.a, [{ op: 'list.finalize', id: l.list, purchaseId: purchase, reuse: true }]);
    const [p] = await rows(db, 'select items from public.purchases where id = $1', [purchase]);
    assert.deepEqual(p.items.map((/** @type {any} */ i) => i.name), ['Lombo']);
  });
});

describe('comprador do link compartilhado', () => {
  const h = (/** @type {string} */ s) => createHash('sha256').update(s).digest('hex');
  /** @param {string} listId */
  async function open(listId) {
    const created = await ok(u.a, [{ op: 'share.create', id: randomUUID(), listId }]);
    const token = randomBytes(32).toString('base64url');
    const [{ r }] = await asService(db, (d) => rows(d, 'select public.share_open($1, $2, $3) as r', [h(created.shareCode), h(token), 'Bia']));
    assert.equal(r.ok, true, JSON.stringify(r));
    return h(token);
  }
  /** @param {string} session @param {unknown} ops */
  const shared = async (session, ops) => (await asService(db, (d) => rows(d, 'select public.share_ops($1, $2::jsonb) as r', [session, JSON.stringify(ops)])))[0].r;

  it('marca e desmarca em falta, com as marcas do comprador; share_read mostra o estado', async () => {
    const l = await newList(u.a, [['Manteiga', 900]]);
    const [m] = l.items;
    const session = await open(l.list);
    await ok(u.a, [{ op: 'item.update', id: m, checked: true }]);
    const r1 = await shared(session, [setU(m, true)]);
    assert.equal(r1.ok, true, JSON.stringify(r1));
    const [row] = await rows(db, 'select checked, unavailable, shopper_marked, shopper_nickname from public.list_items where id = $1', [m]);
    assert.deepEqual(row, { checked: false, unavailable: true, shopper_marked: true, shopper_nickname: 'Bia' });
    const [{ r: read }] = await asService(db, (d) => rows(d, 'select public.share_read($1) as r', [session]));
    assert.equal(read.items.find((/** @type {any} */ i) => i.id === m).unavailable, true);
    // Pego pelo link limpa o em falta.
    assert.equal((await shared(session, [{ op: 'item.update', id: m, checked: true }])).ok, true);
    assert.deepEqual([(await state(m)).checked, (await state(m)).unavailable], [true, false]);
    assert.equal((await shared(session, [setU(m, true), setU(m, false)])).ok, true);
    assert.deepEqual([(await state(m)).checked, (await state(m)).unavailable], [false, false]);
  });

  it('só na lista do link: item de outra lista (mesmo do dono) => not_found; value inválido => invalid_input', async () => {
    const l = await newList(u.a, [['Iogurte', null]]);
    const other = await newList(u.a, [['Leite', null]]);
    const session = await open(l.list);
    const r1 = await shared(session, [setU(other.items[0], true)]);
    assert.equal(r1.error?.code, 'not_found', JSON.stringify(r1));
    assert.equal((await state(other.items[0])).unavailable, false);
    const r2 = await shared(session, [setU(l.items[0], 'sim')]);
    assert.equal(r2.error?.code, 'invalid_input', JSON.stringify(r2));
    // Item na lixeira o comprador não vê.
    await ok(u.a, [{ op: 'item.delete', id: l.items[0] }]);
    assert.equal((await shared(session, [setU(l.items[0], true)])).error?.code, 'not_found');
  });

  it('a função do comprador continua só para service_role', async () => {
    await assert.rejects(asUser(db, u.a, (d) => d.query(`select public.share_ops('x', '[]'::jsonb)`)), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query(`select public.share_ops('x', '[]'::jsonb)`)), /permission denied/);
  });
});

describe('leitura, exportação e RLS', () => {
  it('o dono lê a coluna; a outra conta não vê o item; o export traz items[].unavailable', async () => {
    const l = await newList(u.a, [['Salsicha', null], ['Bacon', null]]);
    await ok(u.a, [setU(l.items[0], true)]);
    const mine = await asUser(db, u.a, (d) => rows(d, 'select id, unavailable from public.list_items where list_id = $1 order by name', [l.list]));
    assert.deepEqual(mine.map((x) => x.unavailable), [false, true]); // Bacon, Salsicha
    assert.deepEqual(await asUser(db, u.b, (d) => rows(d, 'select 1 from public.list_items where list_id = $1', [l.list])), []);
    const [{ r: e }] = await asService(db, (d) => rows(d, 'select public.export_lists($1) as r', [u.a]));
    const items = e.lists.find((/** @type {any} */ x) => x.id === l.list).items;
    assert.deepEqual(Object.fromEntries(items.map((/** @type {any} */ i) => [i.name, i.unavailable])), { Salsicha: true, Bacon: false });
  });
});
