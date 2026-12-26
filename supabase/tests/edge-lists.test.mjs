// @ts-check
// Parte 2 · Edge Functions e listas: account.export inclui listas, sublistas,
// itens (inclusive os da lixeira) e compras; account.delete e admin.delete_user
// apagam tudo pela cascata. Parte 3 (0015): mercados e preços pagos também.
// 0019: a memória item → grupo (item_category_memory) também.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rows, asUser } from './support/db.mjs';
import { setupEdge, STRONG, ADMIN_PW } from './support/edge.mjs';

const TABLES = ['shopping_lists', 'list_sections', 'list_items', 'purchases', 'markets', 'price_points', 'item_category_memory'];

/**
 * @param {import('@electric-sql/pglite').PGlite} db
 * @param {string} who
 */
async function seedLists(db, who) {
  const ids = { list: randomUUID(), trashed: randomUUID(), section: randomUUID(), item: randomUUID(), gone: randomUUID(), purchase: randomUUID(), old: randomUUID(), market: randomUUID() };
  const ops = [
    { op: 'market.create', id: ids.market, name: 'Atacadão', note: 'centro' },
    { op: 'list.create', id: ids.list, name: 'Mercado', limitCents: 30000, marketId: ids.market },
    { op: 'section.create', id: ids.section, listId: ids.list, name: 'Frios' },
    { op: 'item.create', id: ids.item, listId: ids.list, sectionId: ids.section, name: 'Queijo', quantity: 0.333, unit: 'kg', priceCents: 1299 },
    { op: 'item.create', id: ids.gone, listId: ids.list, name: 'Biscoito', quantity: 2, unit: 'pacote' },
    { op: 'item.delete', id: ids.gone },
    { op: 'list.create', id: ids.trashed, name: 'Festa' },
    { op: 'list.delete', id: ids.trashed },
    { op: 'list.create', id: ids.old, name: 'Antiga', marketId: ids.market },
    { op: 'item.create', id: randomUUID(), listId: ids.old, name: 'Sal', quantity: 1, unit: 'un', priceCents: 300 },
  ];
  const [r1] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) r', [JSON.stringify(ops)]));
  assert.equal(r1.r.ok, true, JSON.stringify(r1.r));
  const [itemSal] = await rows(db, `select id from public.list_items where list_id = $1`, [ids.old]);
  const fin = [
    { op: 'item.update', id: itemSal.id, checked: true },
    { op: 'list.finalize', id: ids.old, purchaseId: ids.purchase, reuse: false },
  ];
  const [r2] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) r', [JSON.stringify(fin)]));
  assert.equal(r2.r.ok, true, JSON.stringify(r2.r));
  return ids;
}

/** @param {import('@electric-sql/pglite').PGlite} db @param {string} who */
async function countAll(db, who) {
  let n = 0;
  for (const t of TABLES) n += (await rows(db, `select count(*)::int n from public.${t} where owner_id = $1`, [who]))[0].n;
  return n;
}

describe('account.export com listas (Parte 2)', () => {
  it('inclui listas (também as da lixeira), sublistas, itens (também os da lixeira) e compras; nada de outra pessoa', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('maria');
    const other = await e.seedUser('outra');
    const ids = await seedLists(e.db, id);
    await seedLists(e.db, other);
    const t = await e.tokenFor('maria');
    const r = await e.call('account', { action: 'export' }, { token: t });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    const d = r.json.data;
    assert.equal(d.format, 'equilibrio.merk/export');
    assert.equal(d.lists.length, 2);
    const mercado = d.lists.find((/** @type {any} */ l) => l.id === ids.list);
    assert.equal(mercado.name, 'Mercado');
    assert.equal(mercado.limitCents, 30000);
    assert.equal(mercado.marketId, ids.market);
    assert.equal(mercado.deletedAt, null);
    assert.deepEqual(mercado.sections.map((/** @type {any} */ s) => s.name), ['Frios']);
    assert.equal(mercado.items.length, 2);
    const queijo = mercado.items.find((/** @type {any} */ i) => i.id === ids.item);
    assert.deepEqual(
      { name: queijo.name, quantity: queijo.quantity, unit: queijo.unit, priceCents: queijo.priceCents, sectionId: queijo.sectionId, checked: queijo.checked },
      { name: 'Queijo', quantity: 0.333, unit: 'kg', priceCents: 1299, sectionId: ids.section, checked: false },
    );
    assert.ok(mercado.items.find((/** @type {any} */ i) => i.id === ids.gone).deletedAt, 'item da lixeira vem marcado');
    assert.ok(d.lists.find((/** @type {any} */ l) => l.id === ids.trashed).deletedAt, 'lista da lixeira vem marcada');
    assert.equal(d.purchases.length, 1);
    assert.deepEqual(
      { id: d.purchases[0].id, listName: d.purchases[0].listName, totalCents: d.purchases[0].totalCents },
      { id: ids.purchase, listName: 'Antiga', totalCents: 300 },
    );
    assert.deepEqual(d.purchases[0].items, [{ name: 'Sal', section: null, quantity: 1, unit: 'un', price_cents: 300, line_cents: 300, unavailable: false }]);
    assert.deepEqual([d.purchases[0].marketId, d.purchases[0].marketName], [ids.market, 'Atacadão']);
    // Parte 3: mercados e preços pagos.
    assert.deepEqual(
      d.markets.map((/** @type {any} */ m) => ({ id: m.id, name: m.name, note: m.note })),
      [{ id: ids.market, name: 'Atacadão', note: 'centro' }],
    );
    assert.equal(d.pricePoints.length, 1);
    const pp = d.pricePoints[0];
    assert.deepEqual(
      { purchaseId: pp.purchaseId, marketId: pp.marketId, marketName: pp.marketName, name: pp.name, unit: pp.unit, baseUnit: pp.baseUnit, quantity: pp.quantity, unitPriceCents: pp.unitPriceCents },
      { purchaseId: ids.purchase, marketId: ids.market, marketName: 'Atacadão', name: 'Sal', unit: 'un', baseUnit: 'un', quantity: 1, unitPriceCents: 300 },
    );
    assert.ok(pp.boughtAt && pp.id);
    // 0019: "Queijo" foi criado na sublista "Frios" => a memória aprendeu.
    assert.deepEqual(
      d.itemCategories.map((/** @type {any} */ c) => ({ itemKey: c.itemKey, group: c.group, subgroup: c.subgroup, hits: c.hits })),
      [{ itemKey: 'queijo', group: 'Frios', subgroup: null, hits: 1 }],
    );
    assert.ok(d.itemCategories[0].updatedAt);
    const s = JSON.stringify(d);
    assert.ok(!s.includes(other), 'sem ids de outra pessoa');
    assert.ok(!s.includes('owner_id') && !s.includes(id), 'sem owner_id');
  });

  it('sem listas: arrays vazios', async () => {
    const e = await setupEdge();
    await e.seedUser('nina');
    const t = await e.tokenFor('nina');
    const d = (await e.call('account', { action: 'export' }, { token: t })).json.data;
    assert.deepEqual([d.lists, d.purchases, d.markets, d.pricePoints, d.itemCategories], [[], [], [], [], []]);
  });
});

describe('exclusão da conta com listas', () => {
  it('account.delete apaga listas, sublistas, itens, compras, mercados, preços e grupos aprendidos', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('olga');
    const other = await e.seedUser('pedro');
    await seedLists(e.db, id);
    await seedLists(e.db, other);
    const before = await countAll(e.db, other);
    assert.equal(await countAll(e.db, id), 9); // 2 listas + 1 sublista + 2 itens + 1 compra + 1 mercado + 1 preço + 1 grupo aprendido
    const t = await e.tokenFor('olga');
    const r = await e.call('account', { action: 'delete', password: STRONG }, { token: t });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.equal(await countAll(e.db, id), 0);
    assert.equal(await countAll(e.db, other), before);
  });

  it('admin.delete_user apaga as listas do usuário — e o admin nunca as vê', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('quinn');
    const adminId = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    await seedLists(e.db, id);
    for (const tb of TABLES) {
      assert.deepEqual(await asUser(e.db, adminId, (d) => rows(d, `select * from public.${tb}`)), [], tb);
    }
    const ta = await e.tokenFor('chefe', ADMIN_PW);
    const r = await e.call('admin', { action: 'delete_user', userId: id }, { token: ta });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.equal(await countAll(e.db, id), 0);
  });
});
