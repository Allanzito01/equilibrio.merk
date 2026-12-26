// @ts-check
// Parte 2 · listas: RLS (dono x outro usuário x admin x conta inativa), a RPC
// apply_list_ops (cada op, idempotência, rollback, tetos, finalizar) e o
// arredondamento da linha. Migrations 0010 e 0011.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate } from './support/db.mjs';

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
  u.temp = await createUser(db, 'provisoria', { status: 'active' });
  u.lim = await createUser(db, 'tetos', { status: 'active' });
  u.fin = await createUser(db, 'finaliza', { status: 'active' });
})();

const TABLES = ['shopping_lists', 'list_sections', 'list_items', 'purchases'];

/**
 * Chama a RPC como o usuário e devolve o jsonb de resposta.
 * @param {string} who @param {unknown} ops
 */
async function apply(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}

/** Igual a apply, mas exige ok:true. @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
  return r;
}

/** @param {any} r @param {string} code @param {number|null} [opIndex] */
function assertError(r, code, opIndex) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
  assert.equal(typeof r.error.message, 'string');
  assert.ok(r.error.message.length > 3);
  if (opIndex !== undefined) assert.equal(r.error.opIndex, opIndex, JSON.stringify(r));
}

/** Lê como superusuário (fora do RLS). @param {string} table @param {string} id */
async function row(table, id) {
  return (await rows(db, `select * from public.${table} where id = $1`, [id]))[0];
}

/** Monta uma lista com 1 sublista e 1 item para o usuário. @param {string} who */
async function seedList(who, extra = {}) {
  const ids = { list: randomUUID(), section: randomUUID(), item: randomUUID(), loose: randomUUID() };
  await ok(who, [
    { op: 'list.create', id: ids.list, name: 'Mercado', ...extra },
    { op: 'section.create', id: ids.section, listId: ids.list, name: 'Hortifruti' },
    { op: 'item.create', id: ids.item, listId: ids.list, sectionId: ids.section, name: 'Tomate', quantity: 1.5, unit: 'kg', priceCents: 899 },
    { op: 'item.create', id: ids.loose, listId: ids.list, name: 'Arroz', quantity: 2, unit: 'pacote' },
  ]);
  return ids;
}

// ===========================================================================
describe('RLS das listas', () => {
  it('o dono lê as próprias listas, sublistas, itens e compras', async () => {
    const ids = await seedList(u.a);
    const p = randomUUID();
    await ok(u.a, [{ op: 'item.update', id: ids.item, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    for (const t of TABLES) {
      const r = await asUser(db, u.a, (d) => rows(d, `select owner_id from public.${t}`));
      assert.ok(r.length >= 1, t);
      assert.ok(r.every((x) => x.owner_id === u.a), t);
    }
  });

  it('outro usuário e o ADMIN ATIVO recebem 0 linhas em todas as tabelas', async () => {
    for (const who of [u.b, u.admin]) {
      for (const t of TABLES) {
        const r = await asUser(db, who, (d) => rows(d, `select * from public.${t} where owner_id = $1`, [u.a]));
        assert.deepEqual(r, [], `${t} visível para ${who === u.admin ? 'admin' : 'B'}`);
      }
    }
  });

  it('nenhuma política das listas usa is_admin()', async () => {
    const pol = await rows(
      db,
      `select tablename, policyname, coalesce(qual, '') || coalesce(with_check, '') as expr
         from pg_policies where schemaname = 'public' and tablename = any($1)`,
      [TABLES],
    );
    assert.equal(pol.length, 15);
    for (const p of pol) {
      assert.doesNotMatch(p.expr, /is_admin/, p.policyname);
      assert.match(p.expr, /auth\.uid\(\)/, p.policyname);
      assert.match(p.expr, /is_active_user\(\)/, p.policyname);
    }
  });

  it('outro usuário e o admin não escrevem nas listas de A pela RPC', async () => {
    const ids = await seedList(u.a);
    for (const who of [u.b, u.admin]) {
      assertError(await apply(who, [{ op: 'list.update', id: ids.list, name: 'hack' }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'item.update', id: ids.item, checked: true }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'section.update', id: ids.section, name: 'x' }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'section.create', id: randomUUID(), listId: ids.list, name: 'x' }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'item.create', id: randomUUID(), listId: ids.list, name: 'x', quantity: 1, unit: 'un' }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'list.restore', id: ids.list }]), 'not_found', 0);
      assertError(await apply(who, [{ op: 'list.finalize', id: ids.list, purchaseId: randomUUID(), reuse: false }]), 'not_found', 0);
      // Reusar o id de outro dono num create: recusado, e nada muda.
      assertError(await apply(who, [{ op: 'list.create', id: ids.list, name: 'minha' }]), 'forbidden', 0);
      assertError(await apply(who, [{ op: 'item.create', id: ids.item, listId: ids.list, name: 'x', quantity: 1, unit: 'un' }]), 'not_found', 0);
      // delete/purge/trash de algo que não é seu: nada acontece.
      await ok(who, [{ op: 'list.delete', id: ids.list }, { op: 'item.delete', id: ids.item }, { op: 'section.delete', id: ids.section }, { op: 'trash.empty' }]);
    }
    const l = await row('shopping_lists', ids.list);
    assert.equal(l.name, 'Mercado');
    assert.equal(l.deleted_at, null);
    assert.equal((await row('list_items', ids.item)).deleted_at, null);
    assert.equal((await row('list_sections', ids.section)).deleted_at, null);
  });

  it('B não apaga a compra de A', async () => {
    const ids = await seedList(u.a);
    const p = randomUUID();
    await ok(u.a, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    await ok(u.b, [{ op: 'purchase.delete', id: p }]);
    assert.ok(await row('purchases', p));
    // E o id da compra de A não serve para B finalizar (forbidden, lote desfeito).
    const mine = await seedList(u.b);
    await ok(u.b, [{ op: 'item.update', id: mine.loose, checked: true }]);
    assertError(await apply(u.b, [{ op: 'list.finalize', id: mine.list, purchaseId: p, reuse: false }]), 'forbidden', 0);
    assert.ok(await row('shopping_lists', mine.list));
  });

  it('conta pending, disabled e com senha provisória: RPC forbidden e 0 linhas (mesmo dos próprios dados)', async () => {
    const ids = await seedList(u.temp);
    await db.query('update public.profiles set must_change_password = true where id = $1', [u.temp]);
    for (const who of [u.pending, u.disabled, u.temp]) {
      const r = await apply(who, [{ op: 'list.create', id: randomUUID(), name: 'x' }]);
      assertError(r, 'forbidden', null);
      for (const t of TABLES) {
        assert.deepEqual(await asUser(db, who, (d) => rows(d, `select * from public.${t}`)), [], t);
      }
    }
    assert.equal((await row('shopping_lists', ids.list)).name, 'Mercado');
    await db.query('update public.profiles set must_change_password = false where id = $1', [u.temp]);
    assert.equal((await asUser(db, u.temp, (d) => rows(d, 'select * from public.shopping_lists'))).length, 1);
  });

  it('anônimo não lê as tabelas nem executa a RPC', async () => {
    for (const t of TABLES) {
      await assert.rejects(asAnon(db, (d) => d.query(`select * from public.${t}`)), /permission denied/, t);
    }
    await assert.rejects(asAnon(db, (d) => d.query(`select public.apply_list_ops('[]')`)), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query(`select app_private.line_cents(1, 1)`)), /permission denied/);
  });

  it('o cliente nunca escreve direto (INSERT/UPDATE/DELETE fora da RPC), nem nos próprios dados', async () => {
    const ids = await seedList(u.a);
    const attempts = [
      ['insert into public.shopping_lists (id, owner_id, name) values (gen_random_uuid(), $1, \'x\')', [u.a]],
      ['update public.shopping_lists set name = \'x\' where id = $1', [ids.list]],
      ['delete from public.shopping_lists where id = $1', [ids.list]],
      ['update public.list_sections set name = \'x\' where id = $1', [ids.section]],
      ['delete from public.list_items where id = $1', [ids.item]],
      ['update public.list_items set checked = true where id = $1', [ids.item]],
      ['insert into public.purchases (id, owner_id, list_name, total_cents, items) values (gen_random_uuid(), $1, \'x\', 0, \'[]\')', [u.a]],
    ];
    for (const [sql, params] of attempts) {
      await assert.rejects(
        asUser(db, u.a, (d) => d.query(/** @type {string} */ (sql), /** @type {any[]} */ (params))),
        /escrita direta não permitida/,
        /** @type {string} */ (sql),
      );
    }
    assert.equal((await row('shopping_lists', ids.list)).name, 'Mercado');
  });

  it('service_role só lê (exportação); não escreve', async () => {
    await assert.rejects(
      asService(db, (d) => d.query(`insert into public.shopping_lists (id, owner_id, name) values (gen_random_uuid(), $1, 'x')`, [u.a])),
      /permission denied/,
    );
    const r = await asService(db, (d) => rows(d, 'select count(*)::int n from public.shopping_lists where owner_id = $1', [u.a]));
    assert.ok(r[0].n >= 1);
  });

  it('guarda: owner_id não muda; sublista/item não apontam para lista/sublista de outro dono ou de outra lista', async () => {
    const a = await seedList(u.a);
    const b = await seedList(u.b);
    // Como superusuário (sem RLS), só o trigger segura.
    await assert.rejects(db.query('update public.shopping_lists set owner_id = $2 where id = $1', [a.list, u.b]), /owner_id não pode mudar/);
    await assert.rejects(
      db.query(`insert into public.list_sections (id, owner_id, list_id, name) values (gen_random_uuid(), $1, $2, 'x')`, [u.a, b.list]),
      /outro dono/,
    );
    await assert.rejects(
      db.query(`insert into public.list_items (id, owner_id, list_id, section_id, name, quantity, unit) values (gen_random_uuid(), $1, $2, $3, 'x', 1, 'un')`, [u.a, a.list, b.section]),
      /outra lista ou de outro dono/,
    );
    const other = randomUUID();
    await ok(u.a, [{ op: 'list.create', id: other, name: 'Outra' }]);
    await assert.rejects(db.query('update public.list_items set section_id = $2 where id = $1', [a.loose, b.section]), /outra lista/);
    await assert.rejects(db.query('update public.list_items set list_id = $2 where id = $1', [a.loose, other]), /outra lista/);
    await assert.rejects(db.query('update public.list_sections set list_id = $2 where id = $1', [a.section, other]), /outra lista/);
  });

  it('purchases é imutável: nem o superusuário faz UPDATE', async () => {
    const ids = await seedList(u.a);
    const p = randomUUID();
    await ok(u.a, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    await assert.rejects(db.query('update public.purchases set total_cents = 1 where id = $1', [p]), /imutável/);
  });

  it('authenticated executa só apply_list_ops entre as funções novas do public; app_private fora do PostgREST', async () => {
    const f = await rows(
      db,
      `select p.proname, p.prosecdef, p.proconfig,
              has_function_privilege('authenticated', p.oid, 'execute') as authd,
              has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname in ('apply_list_ops', 'export_lists', 'job_purge_list_trash', 'list_guard', 'list_guard_links')
        order by 1`,
    );
    assert.deepEqual(
      f.map((r) => [r.proname, r.authd, r.svc]),
      [
        ['apply_list_ops', true, false],
        ['export_lists', false, true],
        ['job_purge_list_trash', false, false],
        ['list_guard', false, false],
        ['list_guard_links', false, false],
      ],
    );
    const rpc = f.find((r) => r.proname === 'apply_list_ops');
    assert.equal(rpc.prosecdef, false, 'SECURITY INVOKER');
    assert.deepEqual(rpc.proconfig, ['search_path=""']);
    const priv = await rows(
      db,
      `select p.proname, p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'app_private'`,
    );
    assert.ok(priv.length >= 10);
    for (const r of priv) {
      // Exceções conhecidas: as pontes de limite (QA-18, 0013; links por dia, 0017), sem
      // parâmetros e só para a própria conta, e o lado do comprador da Parte 4 (0017),
      // que só service_role executa (testado em share-links.test.mjs).
      // 0018 (QA-38): share_cancel_owner_links, que só os triggers de conta chamam (EXECUTE para ninguém).
      const definers = ['list_ops_rate_hit', 'share_create_rate_hit', 'share_session_lookup', 'share_open', 'share_read', 'share_leave', 'apply_shared_ops', 'share_cancel_owner_links'];
      assert.equal(r.prosecdef, definers.includes(r.proname), r.proname);
      assert.deepEqual(r.proconfig, ['search_path=""'], r.proname);
    }
    const [s] = await rows(db, `select has_schema_privilege('anon', 'app_private', 'usage') as anon`);
    assert.equal(s.anon, false);
  });
});

// ===========================================================================
describe('apply_list_ops: listas', () => {
  it('list.create normaliza o nome, posição automática e é idempotente', async () => {
    const id1 = randomUUID();
    const id2 = randomUUID();
    const batch = [
      { op: 'list.create', id: id1, name: '  Feira \t do   sábado \n', limitCents: 15000 },
      { op: 'list.create', id: id2, name: 'Farmácia', position: 7 },
    ];
    await ok(u.b, batch);
    await ok(u.b, batch); // reenvio da fila offline: nada muda
    const l1 = await row('shopping_lists', id1);
    assert.equal(l1.name, 'Feira do sábado');
    assert.equal(l1.limit_cents, 15000);
    assert.equal(l1.owner_id, u.b);
    assert.equal((await row('shopping_lists', id2)).position, 7);
    const id3 = randomUUID();
    await ok(u.b, [{ op: 'list.create', id: id3, name: 'Depois' }]);
    assert.ok((await row('shopping_lists', id3)).position > 7);
    const [{ n }] = await rows(db, 'select count(*)::int n from public.shopping_lists where id = any($1)', [[id1, id2]]);
    assert.equal(n, 2);
  });

  it('list.update muda só os campos enviados; limitCents null limpa; updated_at anda, created_at não', async () => {
    const id = randomUUID();
    await ok(u.b, [{ op: 'list.create', id, name: 'Antes', limitCents: 1000 }]);
    const before = await row('shopping_lists', id);
    await db.query(`update public.shopping_lists set updated_at = now() - interval '1 day' where id = $1`, [id]);
    await ok(u.b, [{ op: 'list.update', id, name: 'Depois', position: 3 }]);
    let l = await row('shopping_lists', id);
    assert.deepEqual([l.name, l.limit_cents, l.position], ['Depois', 1000, 3]);
    assert.ok(l.updated_at > before.created_at);
    assert.equal(l.created_at.getTime(), before.created_at.getTime());
    await ok(u.b, [{ op: 'list.update', id, limitCents: null }]);
    l = await row('shopping_lists', id);
    assert.equal(l.limit_cents, null);
    assert.equal(l.name, 'Depois');
    assertError(await apply(u.b, [{ op: 'list.update', id: randomUUID(), name: 'x' }]), 'not_found', 0);
    assertError(await apply(u.b, [{ op: 'list.update', id, name: null }]), 'invalid_input', 0);
    assertError(await apply(u.b, [{ op: 'list.update', id, position: null }]), 'invalid_input', 0);
  });

  it('list.delete vai para a lixeira (filhos não são marcados); repetir ou apagar o inexistente não faz nada; list.restore volta tudo', async () => {
    const ids = await seedList(u.b);
    await ok(u.b, [{ op: 'list.delete', id: ids.list }]);
    const del = (await row('shopping_lists', ids.list)).deleted_at;
    assert.ok(del);
    assert.equal((await row('list_items', ids.item)).deleted_at, null);
    assert.equal((await row('list_sections', ids.section)).deleted_at, null);
    await ok(u.b, [{ op: 'list.delete', id: ids.list }, { op: 'list.delete', id: randomUUID() }]);
    assert.equal((await row('shopping_lists', ids.list)).deleted_at.getTime(), del.getTime());
    await ok(u.b, [{ op: 'list.restore', id: ids.list }, { op: 'list.restore', id: ids.list }]);
    assert.equal((await row('shopping_lists', ids.list)).deleted_at, null);
    assertError(await apply(u.b, [{ op: 'list.restore', id: randomUUID() }]), 'not_found', 0);
  });

  it('com a lista na lixeira, qualquer op de sublista/item dela => not_found (restaure a lista primeiro)', async () => {
    const ids = await seedList(u.b);
    await ok(u.b, [{ op: 'item.delete', id: ids.loose }, { op: 'list.delete', id: ids.list }]);
    const blocked = [
      { op: 'section.create', id: randomUUID(), listId: ids.list, name: 'x' },
      { op: 'section.update', id: ids.section, name: 'x' },
      { op: 'section.delete', id: ids.section },
      { op: 'section.restore', id: ids.section },
      { op: 'item.create', id: randomUUID(), listId: ids.list, name: 'x', quantity: 1, unit: 'un' },
      { op: 'item.update', id: ids.item, checked: true },
      { op: 'item.delete', id: ids.item },
      { op: 'item.restore', id: ids.loose },
      { op: 'list.finalize', id: ids.list, purchaseId: randomUUID(), reuse: true },
    ];
    for (const op of blocked) assertError(await apply(u.b, [op]), 'not_found', 0);
    await ok(u.b, [{ op: 'list.restore', id: ids.list }, { op: 'item.restore', id: ids.loose }]);
    assert.equal((await row('list_items', ids.loose)).deleted_at, null);
  });
});

// ===========================================================================
describe('apply_list_ops: sublistas e itens', () => {
  it('section.create/update; item.create com e sem sublista; posições automáticas', async () => {
    const ids = await seedList(u.b);
    const s2 = randomUUID();
    await ok(u.b, [
      { op: 'section.create', id: s2, listId: ids.list, name: 'Limpeza' },
      { op: 'section.update', id: s2, name: 'Limpeza e casa', position: 9 },
    ]);
    const s = await row('list_sections', s2);
    assert.deepEqual([s.name, s.position, s.owner_id, s.list_id], ['Limpeza e casa', 9, u.b, ids.list]);
    assert.ok(s.position > (await row('list_sections', ids.section)).position);
    const it1 = await row('list_items', ids.item);
    assert.deepEqual([it1.name, Number(it1.quantity), it1.unit, it1.price_cents, it1.checked, it1.section_id], ['Tomate', 1.5, 'kg', 899, false, ids.section]);
    const it2 = await row('list_items', ids.loose);
    assert.equal(it2.section_id, null);
    assert.equal(it2.price_cents, null);
    assert.ok(it2.position > it1.position);
    assertError(await apply(u.b, [{ op: 'section.update', id: randomUUID(), name: 'x' }]), 'not_found', 0);
    assertError(await apply(u.b, [{ op: 'section.create', id: randomUUID(), listId: randomUUID(), name: 'x' }]), 'not_found', 0);
  });

  it('item.update: campos, sectionId null tira da sublista, priceCents null limpa; sublista de outra lista => not_found', async () => {
    const ids = await seedList(u.b);
    const other = await seedList(u.b);
    await ok(u.b, [
      { op: 'item.update', id: ids.item, name: 'Tomate italiano', quantity: 0.75, priceCents: 1099, checked: true, position: 42 },
    ]);
    let i = await row('list_items', ids.item);
    assert.deepEqual([i.name, Number(i.quantity), i.price_cents, i.checked, i.position], ['Tomate italiano', 0.75, 1099, true, 42]);
    await ok(u.b, [{ op: 'item.update', id: ids.item, sectionId: null, priceCents: null }]);
    i = await row('list_items', ids.item);
    assert.equal(i.section_id, null);
    assert.equal(i.price_cents, null);
    await ok(u.b, [{ op: 'item.update', id: ids.item, sectionId: ids.section }]);
    assert.equal((await row('list_items', ids.item)).section_id, ids.section);
    assertError(await apply(u.b, [{ op: 'item.update', id: ids.item, sectionId: other.section }]), 'not_found', 0);
    assertError(await apply(u.b, [{ op: 'item.create', id: randomUUID(), listId: ids.list, sectionId: other.section, name: 'x', quantity: 1, unit: 'un' }]), 'not_found', 0);
    assertError(await apply(u.b, [{ op: 'item.update', id: randomUUID(), checked: true }]), 'not_found', 0);
    assertError(await apply(u.b, [{ op: 'item.update', id: ids.item, checked: 'sim' }]), 'invalid_input', 0);
  });

  it('section.delete leva junto os itens não apagados (MESMO deleted_at); section.restore devolve só esses', async () => {
    const ids = await seedList(u.b);
    const early = randomUUID();
    await ok(u.b, [{ op: 'item.create', id: early, listId: ids.list, sectionId: ids.section, name: 'Alface', quantity: 1, unit: 'un' }]);
    await ok(u.b, [{ op: 'item.delete', id: early }]);
    const earlyDel = (await row('list_items', early)).deleted_at;
    await ok(u.b, [{ op: 'section.delete', id: ids.section }]);
    const s = await row('list_sections', ids.section);
    const i = await row('list_items', ids.item);
    assert.ok(s.deleted_at);
    assert.equal(i.deleted_at.getTime(), s.deleted_at.getTime());
    assert.equal((await row('list_items', early)).deleted_at.getTime(), earlyDel.getTime());
    assert.equal((await row('list_items', ids.loose)).deleted_at, null, 'item sem sublista não é afetado');
    await ok(u.b, [{ op: 'section.delete', id: ids.section }, { op: 'section.delete', id: randomUUID() }]);
    // Sublista na lixeira não recebe itens novos nem movidos.
    assertError(await apply(u.b, [{ op: 'item.update', id: ids.loose, sectionId: ids.section }]), 'not_found', 0);
    await ok(u.b, [{ op: 'section.restore', id: ids.section }, { op: 'section.restore', id: ids.section }]);
    assert.equal((await row('list_sections', ids.section)).deleted_at, null);
    assert.equal((await row('list_items', ids.item)).deleted_at, null);
    assert.ok((await row('list_items', early)).deleted_at, 'apagado antes continua na lixeira');
    assertError(await apply(u.b, [{ op: 'section.restore', id: randomUUID() }]), 'not_found', 0);
  });

  it('item.delete/restore; com a sublista na lixeira o item volta sem sublista', async () => {
    const ids = await seedList(u.b);
    await ok(u.b, [{ op: 'item.delete', id: ids.loose }, { op: 'item.delete', id: ids.loose }, { op: 'item.delete', id: randomUUID() }]);
    assert.ok((await row('list_items', ids.loose)).deleted_at);
    await ok(u.b, [{ op: 'item.restore', id: ids.loose }, { op: 'item.restore', id: ids.loose }]);
    assert.equal((await row('list_items', ids.loose)).deleted_at, null);
    await ok(u.b, [{ op: 'section.delete', id: ids.section }, { op: 'item.restore', id: ids.item }]);
    const i = await row('list_items', ids.item);
    assert.equal(i.deleted_at, null);
    assert.equal(i.section_id, null);
    assert.ok((await row('list_sections', ids.section)).deleted_at);
    assertError(await apply(u.b, [{ op: 'item.restore', id: randomUUID() }]), 'not_found', 0);
  });

  it('trash.empty apaga de vez só a lixeira do próprio usuário', async () => {
    const a = await seedList(u.a);
    const b = await seedList(u.b);
    const gone = await seedList(u.b);
    await ok(u.a, [{ op: 'item.delete', id: a.loose }]);
    await ok(u.b, [{ op: 'item.delete', id: b.loose }, { op: 'section.delete', id: b.section }, { op: 'list.delete', id: gone.list }]);
    await ok(u.b, [{ op: 'trash.empty' }]);
    assert.equal(await row('list_items', b.loose), undefined);
    assert.equal(await row('list_items', b.item), undefined);
    assert.equal(await row('list_sections', b.section), undefined);
    assert.equal(await row('shopping_lists', gone.list), undefined);
    assert.equal(await row('list_items', gone.item), undefined, 'cascata da lista');
    assert.ok(await row('shopping_lists', b.list), 'lista viva fica');
    assert.ok(await row('list_items', a.loose), 'lixeira de A intacta');
    await ok(u.b, [{ op: 'trash.empty' }]);
    assertError(await apply(u.b, [{ op: 'trash.empty', extra: 1 }]), 'invalid_input', 0);
  });
});

// ===========================================================================
describe('apply_list_ops: entrada inválida e rollback', () => {
  const L = randomUUID();
  /** @type {[string, unknown, number|null][]} */
  const cases = [
    ['ops não é array', { ops: [] }, null],
    ['ops vazio', [], null],
    ['201 ops', Array.from({ length: 201 }, () => ({ op: 'trash.empty' })), null],
    ['op não é objeto', ['list.create'], 0],
    ['sem "op"', [{ id: L }], 0],
    ['op desconhecida', [{ op: 'list.drop', id: L }], 0],
    ['campo desconhecido', [{ op: 'list.create', id: L, name: 'x', limit_cents: 1 }], 0],
    ['id inválido', [{ op: 'list.create', id: 'abc', name: 'x' }], 0],
    ['id número', [{ op: 'list.create', id: 1, name: 'x' }], 0],
    ['nome vazio', [{ op: 'list.create', id: L, name: '   ' }], 0],
    ['nome 61', [{ op: 'list.create', id: L, name: 'x'.repeat(61) }], 0],
    ['nome não texto', [{ op: 'list.create', id: L, name: 5 }], 0],
    ['limite negativo', [{ op: 'list.create', id: L, name: 'x', limitCents: -1 }], 0],
    ['limite alto', [{ op: 'list.create', id: L, name: 'x', limitCents: 1000000000 }], 0],
    ['limite fracionado', [{ op: 'list.create', id: L, name: 'x', limitCents: 10.5 }], 0],
    ['limite texto', [{ op: 'list.create', id: L, name: 'x', limitCents: '100' }], 0],
    ['posição fracionada', [{ op: 'list.create', id: L, name: 'x', position: 1.5 }], 0],
    ['posição fora do int', [{ op: 'list.create', id: L, name: 'x', position: 2147483648 }], 0],
  ];
  for (const [title, ops, idx] of cases) {
    it(`invalid_input: ${title}`, async () => {
      assertError(await apply(u.b, ops), 'invalid_input', idx);
      assert.equal(await row('shopping_lists', L), undefined);
    });
  }

  it('itens: quantidade, unidade, preço e nome 80', async () => {
    const id = randomUUID();
    await ok(u.b, [{ op: 'list.create', id, name: 'Validação' }]);
    const base = { op: 'item.create', listId: id, name: 'x', quantity: 1, unit: 'un' };
    for (const bad of [
      { quantity: 0 }, { quantity: -1 }, { quantity: 10000 }, { quantity: 9999.001 }, { quantity: 1.2345 }, { quantity: '1' }, { quantity: null },
      { unit: 'litro' }, { unit: 'KG' }, { unit: null }, { priceCents: -1 }, { priceCents: 100000000 }, { priceCents: 1.5 },
      { name: 'x'.repeat(81) }, { sectionId: 'nao-e-uuid' },
    ]) {
      const r = await apply(u.b, [{ ...base, id: randomUUID(), ...bad }]);
      assertError(r, 'invalid_input', 0);
    }
    const { quantity, ...noQty } = base;
    assertError(await apply(u.b, [{ ...noQty, id: randomUUID() }]), 'invalid_input', 0);
    await ok(u.b, [{ ...base, id: randomUUID(), name: 'y'.repeat(80), quantity: 9999, priceCents: 99999999 }]);
  });

  it('erro no meio do lote desfaz TUDO (opIndex aponta a op ruim)', async () => {
    const list = randomUUID();
    const sec = randomUUID();
    const existing = await seedList(u.b);
    const r = await apply(u.b, [
      { op: 'list.create', id: list, name: 'Nova' },
      { op: 'section.create', id: sec, listId: list, name: 'S' },
      { op: 'item.update', id: existing.item, checked: true, name: 'Mudou' },
      { op: 'list.delete', id: existing.list },
      { op: 'item.create', id: randomUUID(), listId: list, name: 'x', quantity: 1.5, unit: 'un' },
      { op: 'list.create', id: randomUUID(), name: 'nunca' },
    ]);
    assertError(r, 'invalid_input', 4);
    assert.equal(r.error.message, 'Nessa unidade a quantidade precisa ser um número inteiro.');
    assert.equal(await row('shopping_lists', list), undefined);
    assert.equal(await row('list_sections', sec), undefined);
    const i = await row('list_items', existing.item);
    assert.deepEqual([i.checked, i.name], [false, 'Tomate']);
    assert.equal((await row('shopping_lists', existing.list)).deleted_at, null);
    // E a transação continua utilizável: o próximo lote passa.
    await ok(u.b, [{ op: 'list.create', id: list, name: 'Nova' }]);
  });

  it('depois da RPC (com sucesso ou erro) o marcador de escrita não fica ligado na transação', async () => {
    await asUser(db, u.b, async (d) => {
      await d.exec('begin');
      try {
        await d.query(`select public.apply_list_ops($1::jsonb)`, [JSON.stringify([{ op: 'list.create', id: randomUUID(), name: 'Marcador' }])]);
        await assert.rejects(
          d.query(`insert into public.shopping_lists (id, owner_id, name) values (gen_random_uuid(), $1, 'x')`, [u.b]),
          /escrita direta não permitida/,
        );
      } finally {
        await d.exec('rollback');
      }
    });
  });
});

// ===========================================================================
describe('unidade inteira x decimal', () => {
  it('decimal (até 3 casas) só em kg/g/L/ml; demais só inteiros', async () => {
    const list = randomUUID();
    await ok(u.b, [{ op: 'list.create', id: list, name: 'Unidades' }]);
    for (const unit of ['kg', 'g', 'L', 'ml']) {
      await ok(u.b, [{ op: 'item.create', id: randomUUID(), listId: list, name: unit, quantity: 0.001, unit }]);
    }
    for (const unit of ['un', 'pacote', 'caixa', 'duzia', 'bandeja']) {
      await ok(u.b, [{ op: 'item.create', id: randomUUID(), listId: list, name: unit, quantity: 3, unit }]);
      const r = await apply(u.b, [{ op: 'item.create', id: randomUUID(), listId: list, name: unit, quantity: 0.5, unit }]);
      assertError(r, 'invalid_input', 0);
      assert.match(r.error.message, /número inteiro/);
    }
    // Trocar só a unidade de kg (0,5) para un: recusado; trocar as duas juntas: ok.
    const item = randomUUID();
    await ok(u.b, [{ op: 'item.create', id: item, listId: list, name: 'Queijo', quantity: 0.5, unit: 'kg' }]);
    assertError(await apply(u.b, [{ op: 'item.update', id: item, unit: 'un' }]), 'invalid_input', 0);
    await ok(u.b, [{ op: 'item.update', id: item, unit: 'un', quantity: 1 }]);
    const i = await row('list_items', item);
    assert.deepEqual([i.unit, Number(i.quantity)], ['un', 1]);
  });
});

// ===========================================================================
describe('arredondamento da linha (centavos, meio para cima)', () => {
  /** @type {[number, number, number][]} [quantidade, preço por unidade, linha] */
  const cases = [
    [0.333, 1299, 433], // 432,567
    [1.5, 199, 299], // 298,5 → 299
    [0.005, 100, 1], // 0,5 → 1
    [0.004, 100, 0], // 0,4 → 0
    [2, 350, 700],
    [0.125, 1, 0], // 0,125 → 0
    [1.25, 2, 3], // 2,5 → 3
    [9999, 99999999, 999899990001],
  ];
  for (const [q, p, expected] of cases) {
    it(`${q} × ${p} = ${expected}`, async () => {
      const [r] = await rows(db, 'select app_private.line_cents($1::numeric, $2::int)::text as v', [String(q), p]);
      assert.equal(r.v, String(expected));
    });
  }

  it('o retrato da compra usa a mesma conta (0,333 kg × 1299 → 433)', async () => {
    const list = randomUUID();
    const item = randomUUID();
    const p = randomUUID();
    await ok(u.fin, [
      { op: 'list.create', id: list, name: 'Arredonda' },
      { op: 'item.create', id: item, listId: list, name: 'Queijo', quantity: 0.333, unit: 'kg', priceCents: 1299 },
      { op: 'item.update', id: item, checked: true },
      { op: 'list.finalize', id: list, purchaseId: p, reuse: false },
    ]);
    const pr = await row('purchases', p);
    assert.equal(Number(pr.total_cents), 433);
    assert.deepEqual(pr.items, [{ name: 'Queijo', section: null, quantity: 0.333, unit: 'kg', price_cents: 1299, line_cents: 433, unavailable: false }]);
  });
});

// ===========================================================================
describe('list.finalize e histórico', () => {
  it('nothing_checked sem item marcado (itens na lixeira não contam); nada é gravado', async () => {
    const ids = await seedList(u.fin);
    const p = randomUUID();
    assertError(await apply(u.fin, [{ op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]), 'nothing_checked', 0);
    await ok(u.fin, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'item.delete', id: ids.loose }]);
    assertError(await apply(u.fin, [{ op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]), 'nothing_checked', 0);
    assert.equal(await row('purchases', p), undefined);
    assertError(await apply(u.fin, [{ op: 'list.finalize', id: ids.list, purchaseId: p }]), 'invalid_input', 0);
  });

  it('reuse true: retrato imutável com itens marcados; itens voltam desmarcados e sem preço; sublistas e itens ficam', async () => {
    const list = randomUUID();
    const sA = randomUUID();
    const sB = randomUUID();
    const [i1, i2, i3, i4, i5] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await ok(u.fin, [
      { op: 'list.create', id: list, name: 'Compra do mês', limitCents: 20000 },
      { op: 'section.create', id: sB, listId: list, name: 'Bebidas', position: 2 },
      { op: 'section.create', id: sA, listId: list, name: 'Hortifruti', position: 1 },
      { op: 'item.create', id: i1, listId: list, sectionId: sB, name: 'Suco', quantity: 2, unit: 'un', priceCents: 750 },
      { op: 'item.create', id: i2, listId: list, sectionId: sA, name: 'Banana', quantity: 1.2, unit: 'kg', priceCents: 599 },
      { op: 'item.create', id: i3, listId: list, name: 'Sabão', quantity: 1, unit: 'caixa' }, // marcado, sem preço
      { op: 'item.create', id: i4, listId: list, name: 'Pão', quantity: 6, unit: 'un', priceCents: 80 }, // não marcado
      { op: 'item.create', id: i5, listId: list, name: 'Leite', quantity: 12, unit: 'un', priceCents: 499 }, // marcado e apagado
    ]);
    const p = randomUUID();
    await ok(u.fin, [
      ...[i1, i2, i3, i5].map((id) => ({ op: 'item.update', id, checked: true })),
      { op: 'item.delete', id: i5 },
      { op: 'list.finalize', id: list, purchaseId: p, reuse: true },
    ]);
    const pr = await row('purchases', p);
    assert.equal(pr.list_name, 'Compra do mês');
    assert.equal(pr.limit_cents, 20000);
    assert.ok(pr.finished_at instanceof Date);
    // 2×750 = 1500; 1,2×599 = 718,8 → 719; sabão sem preço não soma.
    assert.equal(Number(pr.total_cents), 2219);
    assert.deepEqual(pr.items, [
      // 0020: cada item do retrato diz se estava em falta.
      { name: 'Sabão', section: null, quantity: 1, unit: 'caixa', price_cents: null, line_cents: null, unavailable: false },
      { name: 'Banana', section: 'Hortifruti', quantity: 1.2, unit: 'kg', price_cents: 599, line_cents: 719, unavailable: false },
      { name: 'Suco', section: 'Bebidas', quantity: 2, unit: 'un', price_cents: 750, line_cents: 1500, unavailable: false },
    ]);
    const items = await rows(db, 'select id, checked, price_cents, deleted_at from public.list_items where list_id = $1', [list]);
    assert.equal(items.length, 5);
    for (const i of items) {
      assert.equal(i.checked, false);
      assert.equal(i.price_cents, null);
    }
    assert.equal((await rows(db, 'select count(*)::int n from public.list_sections where list_id = $1', [list]))[0].n, 2);
    assert.ok(await row('shopping_lists', list));
    // Reenvio (fila offline): nada muda, nenhuma compra nova.
    await ok(u.fin, [{ op: 'list.finalize', id: list, purchaseId: p, reuse: true }]);
    assert.equal((await rows(db, 'select count(*)::int n from public.purchases where id = $1', [p]))[0].n, 1);
  });

  it('reuse false: a lista sai de vez (sem lixeira), a compra fica; reenvio não faz nada', async () => {
    const ids = await seedList(u.fin);
    const p = randomUUID();
    await ok(u.fin, [{ op: 'item.update', id: ids.item, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: false }]);
    assert.equal(await row('shopping_lists', ids.list), undefined);
    assert.equal(await row('list_items', ids.item), undefined);
    assert.equal(await row('list_sections', ids.section), undefined);
    const pr = await row('purchases', p);
    assert.equal(Number(pr.total_cents), 1349); // 1,5 × 899 = 1348,5 → 1349
    await ok(u.fin, [{ op: 'list.finalize', id: ids.list, purchaseId: p, reuse: false }]);
    assertError(await apply(u.fin, [{ op: 'list.finalize', id: ids.list, purchaseId: randomUUID(), reuse: false }]), 'not_found', 0);
  });

  it('purchase.delete apaga a compra; repetir não faz nada', async () => {
    const ids = await seedList(u.fin);
    const p = randomUUID();
    await ok(u.fin, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    await ok(u.fin, [{ op: 'purchase.delete', id: p }, { op: 'purchase.delete', id: p }]);
    assert.equal(await row('purchases', p), undefined);
  });

  it('teto de 500 compras: a mais antiga sai', async () => {
    const who = await createUser(db, 'historico', { status: 'active' });
    await db.query(
      `insert into public.purchases (id, owner_id, list_name, finished_at, total_cents, items)
       select gen_random_uuid(), $1, 'Antiga ' || g, now() - (g || ' days')::interval, 0, '[]'
         from generate_series(1, 500) g`,
      [who],
    );
    const ids = await seedList(who);
    const p = randomUUID();
    await ok(who, [{ op: 'item.update', id: ids.loose, checked: true }, { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    const r = await rows(db, 'select list_name from public.purchases where owner_id = $1', [who]);
    assert.equal(r.length, 500);
    assert.ok(r.some((x) => x.list_name === 'Mercado'));
    assert.ok(!r.some((x) => x.list_name === 'Antiga 500'), 'a mais antiga saiu');
    assert.ok(r.some((x) => x.list_name === 'Antiga 499'));
  });
});

// ===========================================================================
describe('tetos por usuário', () => {
  it('50 listas não apagadas; apagada não conta; list.restore acima de 50 => limit_reached', async () => {
    const ids = Array.from({ length: 50 }, () => randomUUID());
    await ok(u.lim, ids.map((id, i) => ({ op: 'list.create', id, name: `Lista ${i + 1}` })));
    const extra = randomUUID();
    const r = await apply(u.lim, [{ op: 'list.create', id: extra, name: 'Uma a mais' }]);
    assertError(r, 'limit_reached', 0);
    assert.match(r.error.message, /50 listas/);
    // Recriar um id existente (idempotente) não esbarra no teto.
    await ok(u.lim, [{ op: 'list.create', id: ids[0], name: 'Lista 1' }]);
    await ok(u.lim, [{ op: 'list.delete', id: ids[0] }, { op: 'list.create', id: extra, name: 'Agora cabe' }]);
    assertError(await apply(u.lim, [{ op: 'list.restore', id: ids[0] }]), 'limit_reached', 0);
    await ok(u.lim, [{ op: 'list.delete', id: extra }, { op: 'list.restore', id: ids[0] }]);
  });

  it('30 sublistas por lista, contando as da lixeira', async () => {
    const list = randomUUID();
    await ok(u.b, [{ op: 'list.create', id: list, name: 'Muitas sublistas' }]);
    const secs = Array.from({ length: 30 }, () => randomUUID());
    await ok(u.b, secs.map((id, i) => ({ op: 'section.create', id, listId: list, name: `S${i}` })));
    await ok(u.b, [{ op: 'section.delete', id: secs[0] }]);
    assertError(await apply(u.b, [{ op: 'section.create', id: randomUUID(), listId: list, name: 'S31' }]), 'limit_reached', 0);
    await ok(u.b, [{ op: 'section.restore', id: secs[0] }]);
    await ok(u.b, [{ op: 'section.delete', id: secs[0] }, { op: 'trash.empty' }, { op: 'section.create', id: randomUUID(), listId: list, name: 'S31' }]);
  });

  it('300 itens por lista, contando os da lixeira', async () => {
    const list = randomUUID();
    await ok(u.b, [{ op: 'list.create', id: list, name: 'Muitos itens' }]);
    const items = Array.from({ length: 300 }, () => randomUUID());
    const mk = (/** @type {string} */ id, /** @type {number} */ i) => ({ op: 'item.create', id, listId: list, name: `Item ${i}`, quantity: 1, unit: 'un' });
    await ok(u.b, items.slice(0, 200).map(mk));
    await ok(u.b, items.slice(200).map((id, i) => mk(id, i + 200)));
    await ok(u.b, [{ op: 'item.delete', id: items[0] }]);
    const r = await apply(u.b, [mk(randomUUID(), 301)]);
    assertError(r, 'limit_reached', 0);
    assert.match(r.error.message, /300 itens/);
    await ok(u.b, [{ op: 'trash.empty' }, mk(randomUUID(), 301)]);
  });

  it('lote de 200 ops é aceito', async () => {
    await ok(u.b, Array.from({ length: 200 }, () => ({ op: 'trash.empty' })));
  });
});
