// @ts-check
// Parte 2 · lixeira de 30 dias (job_purge_list_trash, migration 0012) e o que
// a exclusão da conta leva junto (cascata).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDb, createUser, rows, asUser, asService, resetListOpsRate } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
await (async () => {
  db = await createDb();
})();

/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  assert.deepEqual(r.r, { ok: true, applied: ops.length }, JSON.stringify(r.r));
}

/** @param {string} table @param {string} id */
const exists = async (table, id) => (await rows(db, `select 1 from public.${table} where id = $1`, [id])).length === 1;

/** @param {string} table @param {string} id @param {string} ageSql */
const age = (table, id, ageSql) => db.query(`update public.${table} set deleted_at = now() - $2::interval where id = $1`, [id, ageSql]);

/** @param {string} who */
async function seed(who) {
  const ids = { list: randomUUID(), section: randomUUID(), item: randomUUID(), loose: randomUUID() };
  await ok(who, [
    { op: 'list.create', id: ids.list, name: 'Mercado' },
    { op: 'section.create', id: ids.section, listId: ids.list, name: 'Padaria' },
    { op: 'item.create', id: ids.item, listId: ids.list, sectionId: ids.section, name: 'Pão', quantity: 6, unit: 'un' },
    { op: 'item.create', id: ids.loose, listId: ids.list, name: 'Café', quantity: 1, unit: 'pacote', priceCents: 1890 },
  ]);
  return ids;
}

describe('rotina da lixeira (30 dias)', () => {
  it('apaga de vez o que está na lixeira há mais de 30 dias e mantém o resto', async () => {
    const who = await createUser(db, 'lixeira', { status: 'active' });
    const old = await seed(who);
    const recent = await seed(who);
    const live = await seed(who);
    // Velhos (31 dias): item avulso, sublista com o item dela, lista inteira.
    await ok(who, [
      { op: 'item.delete', id: old.loose },
      { op: 'section.delete', id: old.section },
      { op: 'list.delete', id: recent.list },
    ]);
    await age('list_items', old.loose, '31 days');
    await age('list_sections', old.section, '31 days');
    await age('list_items', old.item, '31 days');
    // Lista na lixeira há 29 dias: fica.
    await age('shopping_lists', recent.list, '29 days');

    const oldList = await seed(who);
    await ok(who, [{ op: 'list.delete', id: oldList.list }]);
    await age('shopping_lists', oldList.list, '30 days 1 minute');

    const [{ n }] = await rows(db, 'select public.job_purge_list_trash() as n');
    assert.equal(n, 4); // 2 itens + 1 sublista + 1 lista (os filhos da lista vão por cascata)

    assert.equal(await exists('list_items', old.loose), false);
    assert.equal(await exists('list_sections', old.section), false);
    assert.equal(await exists('list_items', old.item), false);
    assert.equal(await exists('shopping_lists', old.list), true, 'a lista viva fica');
    assert.equal(await exists('shopping_lists', oldList.list), false);
    assert.equal(await exists('list_items', oldList.item), false, 'cascata');
    assert.equal(await exists('shopping_lists', recent.list), true, '29 dias: fica');
    assert.equal(await exists('list_items', recent.item), true);
    for (const id of [live.item, live.loose]) assert.equal(await exists('list_items', id), true);

    // Idempotente.
    assert.equal((await rows(db, 'select public.job_purge_list_trash() as n'))[0].n, 0);
  });

  it('a rotina não apaga o histórico de compras', async () => {
    const who = await createUser(db, 'historico.fica', { status: 'active' });
    const ids = await seed(who);
    const p = randomUUID();
    await ok(who, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: false }]);
    const veryOld = randomUUID();
    await db.query(
      `insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items)
       values ($1, $2, 'De um ano atrás', now() - interval '400 days', 0, '[]')`,
      [veryOld, who],
    );
    await rows(db, 'select public.job_purge_list_trash()');
    assert.equal(await exists('purchases', p), true);
    assert.equal(await exists('purchases', veryOld), true, 'histórico fica enquanto a conta existir');
  });

  it('só o dono do banco (pg_cron) executa a rotina', async () => {
    const who = await createUser(db, 'curioso', { status: 'active' });
    await assert.rejects(asUser(db, who, (d) => d.query('select public.job_purge_list_trash()')), /permission denied/);
    await assert.rejects(asService(db, (d) => d.query('select public.job_purge_list_trash()')), /permission denied/);
  });
});

describe('exclusão da conta apaga listas, sublistas, itens e compras (cascata)', () => {
  it('apagar auth.users leva tudo; os dados de outra pessoa ficam', async () => {
    const who = await createUser(db, 'vai.embora', { status: 'active' });
    const other = await createUser(db, 'fica.aqui', { status: 'active' });
    const ids = await seed(who);
    const keep = await seed(other);
    const p = randomUUID();
    await ok(who, [
      { op: 'item.update', id: ids.loose, checked: true },
      { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true },
      { op: 'item.delete', id: ids.item },
    ]);
    await db.query('delete from auth.users where id = $1', [who]);
    for (const t of ['shopping_lists', 'list_sections', 'list_items', 'purchases']) {
      const [{ n }] = await rows(db, `select count(*)::int n from public.${t} where owner_id = $1`, [who]);
      assert.equal(n, 0, t);
    }
    assert.equal(await exists('shopping_lists', keep.list), true);
    assert.equal(await exists('list_items', keep.item), true);
  });

  it('cadastro pendente excluído pela rotina de 30 dias também não deixa listas', async () => {
    // Um pendente não consegue criar listas (RLS); conferimos só que a rotina roda com as FKs novas.
    const who = await createUser(db, 'pendente.velho', { status: 'pending', createdAt: new Date(Date.now() - 40 * 864e5).toISOString() });
    await rows(db, 'select public.job_purge_stale_pending()');
    assert.equal((await rows(db, 'select 1 from public.profiles where id = $1', [who])).length, 0);
  });
});
