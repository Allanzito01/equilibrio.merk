// @ts-check
// Parte 2 · correções da revisão de QA (docs/reviews/p2.md), migrations 0013 e 0014:
//  QA-18: orçamento de 3000 linhas por lote (batch_too_large, 0014) + no máximo 60 lotes/min por conta;
//  QA-19: tetos por conta somando a lixeira (100 listas, 5000 itens);
//  QA-21: funções novas não nascem executáveis por PUBLIC.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
await (async () => {
  db = await createDb();
})();

/** Chamada crua (NÃO zera o limite de lotes). @param {string} who @param {unknown} ops */
async function call(who, ops) {
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}

/** Zera o limite e chama. @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db);
  return call(who, ops);
}

/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
}

/** @param {any} r @param {string} code @param {number|null} [opIndex] */
function assertError(r, code, opIndex) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
  if (opIndex !== undefined) assert.equal(r.error.opIndex, opIndex, JSON.stringify(r));
}

/** Lista com uma sublista de n itens (criados pela RPC, em lotes de 200). @param {string} who @param {number} n */
async function bigList(who, n) {
  const list = randomUUID();
  const section = randomUUID();
  await ok(who, [{ op: 'list.create', id: list, name: 'Grande' }, { op: 'section.create', id: section, listId: list, name: 'S' }]);
  const items = Array.from({ length: n }, (_, i) => ({ op: 'item.create', id: randomUUID(), listId: list, sectionId: section, name: `Item ${i}`, quantity: 1, unit: 'un', priceCents: 100 + i }));
  for (let i = 0; i < items.length; i += 200) await ok(who, items.slice(i, i + 200));
  return { list, section, items: items.map((x) => x.id) };
}

/** Cria, como superusuário (rápido), `lists` listas com `perList` itens cada; `deleted` marca tudo como lixeira. */
async function bulk(/** @type {string} */ who, /** @type {number} */ lists, /** @type {number} */ perList, deleted = false) {
  await db.query(
    `with l as (
       insert into public.shopping_lists (id, owner_id, name, deleted_at)
       select gen_random_uuid(), $1, 'Massa ' || g, case when $4 then now() else null end from generate_series(1, $2) g
       returning id
     )
     insert into public.list_items (id, owner_id, list_id, name, quantity, unit, deleted_at)
     select gen_random_uuid(), $1, l.id, 'x', 1, 'un', case when $4 then now() else null end
       from l cross join generate_series(1, $3)`,
    [who, lists, perList, deleted],
  );
}

// ===========================================================================
describe('QA-18 · orçamento de 3000 linhas por lote', () => {
  it('apagar/restaurar sublista de 300 itens em laço: recusado na op que passa de 3000 linhas, lote desfeito', async () => {
    const who = await createUser(db, 'orcamento', { status: 'active' });
    const { section, items } = await bigList(who, 300);
    const toggle = [];
    for (let i = 0; i < 10; i++) toggle.push({ op: 'section.delete', id: section }, { op: 'section.restore', id: section });
    const r = await apply(who, toggle);
    // Código próprio (0014): não é teto, a op é válida e o front reenvia em outro lote.
    assertError(r, 'batch_too_large', 9); // 301 linhas por op: 9 × 301 = 2709; a 10ª chega a 3010
    assert.equal(r.error.message, 'Alterações demais de uma vez. Tente de novo em partes.');
    const [s] = await rows(db, 'select deleted_at from public.list_sections where id = $1', [section]);
    assert.equal(s.deleted_at, null);
    const [{ n }] = await rows(db, 'select count(*)::int n from public.list_items where id = any($1) and deleted_at is null', [items]);
    assert.equal(n, 300, 'nada ficou na lixeira');
    // Até 9 ops do mesmo tipo cabem.
    await ok(who, toggle.slice(0, 9));
  });

  it('uso normal cabe: 200 item.create, 200 item.update, finalizar com 300 itens marcados (reaproveitar e encerrar)', async () => {
    const who = await createUser(db, 'uso.normal', { status: 'active' });
    const a = await bigList(who, 300);
    await ok(who, a.items.slice(0, 200).map((id) => ({ op: 'item.update', id, checked: true })));
    await ok(who, [
      ...a.items.slice(200).map((id) => ({ op: 'item.update', id, checked: true })),
      { op: 'list.finalize', id: a.list, purchaseId: randomUUID(), reuse: true },
    ]);
    const [{ checked }] = await rows(db, 'select count(*) filter (where checked)::int checked from public.list_items where list_id = $1', [a.list]);
    assert.equal(checked, 0);
    await ok(who, a.items.slice(0, 200).map((id) => ({ op: 'item.update', id, checked: true })));
    await ok(who, [
      ...a.items.slice(200).map((id) => ({ op: 'item.update', id, checked: true })),
      { op: 'list.finalize', id: a.list, purchaseId: randomUUID(), reuse: false },
    ]);
    assert.equal((await rows(db, 'select 1 from public.shopping_lists where id = $1', [a.list])).length, 0);
  });

  it('trash.empty não conta no orçamento: esvazia uma lixeira grande (5000 itens) de uma vez', async () => {
    const who = await createUser(db, 'lixeira.cheia', { status: 'active' });
    // 17 listas vivas com 294 itens cada, todos na lixeira individualmente (4998 linhas diretas).
    await bulk(who, 17, 294);
    await db.query(`update public.list_items set deleted_at = now() where owner_id = $1`, [who]);
    await bulk(who, 1, 2, true);
    const t0 = Date.now();
    await ok(who, [{ op: 'trash.empty' }]);
    const ms = Date.now() - t0;
    const [{ n }] = await rows(db, 'select count(*)::int n from public.list_items where owner_id = $1', [who]);
    assert.equal(n, 0);
    assert.ok(ms < 60000, `${ms} ms`);
  });

  it('o pior lote aceito (200 ops, perto de 3000 linhas) e um de 200 criações: tempo medido no PGlite', async (t) => {
    const who = await createUser(db, 'medida', { status: 'active' });
    const { section } = await bigList(who, 300);
    const nine = [];
    for (let i = 0; i < 9; i++) nine.push({ op: i % 2 ? 'section.restore' : 'section.delete', id: section });
    // 9 ops pesadas (2709 linhas) + 191 ops que mexem em 1 linha cada = 2900 linhas.
    const list = randomUUID();
    const light = [{ op: 'list.create', id: list, name: 'Leve' }, ...Array.from({ length: 190 }, () => ({ op: 'list.update', id: list, name: 'Leve' }))];
    let t0 = Date.now();
    await ok(who, [...nine, ...light]);
    const worst = Date.now() - t0;
    const creates = Array.from({ length: 200 }, (_, i) => ({ op: 'item.create', id: randomUUID(), listId: list, name: `n${i}`, quantity: 1, unit: 'un' }));
    t0 = Date.now();
    await ok(who, creates.slice(0, 200));
    const create200 = Date.now() - t0;
    t.diagnostic(`PGlite: lote de 200 ops com 2900 linhas = ${worst} ms; 200 item.create = ${create200} ms`);
  });
});

// ===========================================================================
describe('QA-18 · no máximo 60 lotes por minuto por conta', () => {
  it('a 61ª chamada no minuto recebe rate_limited (opIndex null) e não aplica nada', async () => {
    const who = await createUser(db, 'apressada', { status: 'active' });
    await resetListOpsRate(db);
    for (let i = 0; i < 60; i++) {
      const r = await call(who, [{ op: 'trash.empty' }]);
      assert.equal(r.ok, true, `chamada ${i + 1}: ${JSON.stringify(r)}`);
    }
    const id = randomUUID();
    const r = await call(who, [{ op: 'list.create', id, name: 'Não entra' }]);
    assert.deepEqual(r, { ok: false, error: { code: 'rate_limited', message: 'Muitas alterações seguidas. Aguarde um minuto.', opIndex: null } });
    assert.equal((await rows(db, 'select 1 from public.shopping_lists where id = $1', [id])).length, 0);

    // Outra conta não é afetada.
    const other = await createUser(db, 'calma', { status: 'active' });
    assert.equal((await call(other, [{ op: 'trash.empty' }])).ok, true);

    // Lote recusado por erro também conta (a contagem fica fora do bloco que desfaz o lote).
    const [{ hits }] = await rows(db, `select hits from public.rate_limits where bucket = 'list_ops' and key = $1`, [who]);
    assert.equal(hits, 61);

    // Passado o minuto, volta a aceitar.
    await db.query(`update public.rate_limits set window_start = now() - interval '61 seconds' where bucket = 'list_ops' and key = $1`, [who]);
    assert.equal((await call(who, [{ op: 'list.create', id, name: 'Agora entra' }])).ok, true);
  });

  it('conta inativa recebe forbidden sem gastar o limite; lote inválido gasta', async () => {
    const who = await createUser(db, 'inativa.rl', { status: 'pending' });
    await resetListOpsRate(db);
    assertError(await call(who, [{ op: 'trash.empty' }]), 'forbidden', null);
    assert.equal((await rows(db, `select 1 from public.rate_limits where bucket = 'list_ops' and key = $1`, [who])).length, 0);
    const active = await createUser(db, 'invalida.rl', { status: 'active' });
    assertError(await call(active, []), 'invalid_input', null);
    assert.equal((await rows(db, `select hits from public.rate_limits where bucket = 'list_ops' and key = $1`, [active]))[0].hits, 1);
  });

  it('a ponte é estreita: SECURITY DEFINER no app_private, sem parâmetros, só authenticated executa', async () => {
    const [f] = await rows(
      db,
      `select p.prosecdef, p.proconfig, p.pronargs,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd,
              has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.proname = 'list_ops_rate_hit'`,
    );
    assert.deepEqual(f, { prosecdef: true, proconfig: ['search_path=""'], pronargs: 0, anon: false, authd: true, svc: false });
    await assert.rejects(asService(db, (d) => d.query('select app_private.list_ops_rate_hit()')), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query('select app_private.list_ops_rate_hit()')), /permission denied/);
    // app_private fica fora da API: o PostgREST só expõe o public.
    const toml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'config.toml'), 'utf8');
    const schemas = /^schemas = \[(.*)\]$/m.exec(toml)?.[1];
    assert.equal(schemas, '"public"');
    assert.doesNotMatch(/^extra_search_path = .*$/m.exec(toml)?.[0] ?? '', /app_private/);
  });
});

// ===========================================================================
describe('QA-19 · tetos por conta somando a lixeira', () => {
  it('100 listas somando vivas e lixeira; esvaziar a lixeira libera', async () => {
    const who = await createUser(db, 'cem.listas', { status: 'active' });
    await bulk(who, 60, 0, true); // 60 na lixeira
    await bulk(who, 40, 0); // 40 vivas
    const r = await apply(who, [{ op: 'list.create', id: randomUUID(), name: 'A 101ª' }]);
    assertError(r, 'limit_reached', 0);
    assert.equal(r.error.message, 'Você chegou a 100 listas, contando a lixeira. Esvazie a lixeira para criar mais.');
    await ok(who, [{ op: 'trash.empty' }, { op: 'list.create', id: randomUUID(), name: 'Cabe' }]);
  });

  it('o teto de 50 vivas continua valendo (mensagem própria)', async () => {
    const who = await createUser(db, 'cinquenta.vivas', { status: 'active' });
    await bulk(who, 50, 0);
    const r = await apply(who, [{ op: 'list.create', id: randomUUID(), name: 'x' }]);
    assertError(r, 'limit_reached', 0);
    assert.match(r.error.message, /limite de 50 listas/);
  });

  it('list.restore: com mais de 100 listas na conta (dados antigos), não restaura', async () => {
    const who = await createUser(db, 'restaura.cem', { status: 'active' });
    await bulk(who, 101, 0, true);
    const [{ id }] = await rows(db, 'select id from public.shopping_lists where owner_id = $1 limit 1', [who]);
    const r = await apply(who, [{ op: 'list.restore', id }]);
    assertError(r, 'limit_reached', 0);
    assert.match(r.error.message, /100 listas, contando a lixeira/);
    // Com exatamente 100 (contando a própria), restaurar é permitido: não cria linha.
    await db.query(`delete from public.shopping_lists where id = (select id from public.shopping_lists where owner_id = $1 and id <> $2 limit 1)`, [who, id]);
    await ok(who, [{ op: 'list.restore', id }]);
  });

  it('5000 itens por conta somando a lixeira; vale dentro do mesmo lote; esvaziar libera', async () => {
    const who = await createUser(db, 'cinco.mil', { status: 'active' });
    await bulk(who, 16, 300); // 4800
    const list = randomUUID();
    await ok(who, [{ op: 'list.create', id: list, name: 'Última' }]);
    const mk = (/** @type {number} */ i) => ({ op: 'item.create', id: randomUUID(), listId: list, name: `i${i}`, quantity: 1, unit: 'un' });
    // 200 cabem exatamente (4800 + 200 = 5000); a 201ª no mesmo lote não.
    const r = await apply(who, Array.from({ length: 200 }, (_, i) => mk(i)));
    assert.equal(r.ok, true, JSON.stringify(r));
    const over = await apply(who, [mk(999)]);
    assertError(over, 'limit_reached', 0);
    assert.equal(over.error.message, 'Você chegou a 5000 itens, contando a lixeira. Esvazie a lixeira para adicionar mais.');
    // Dentro de um lote: apaga 1 item (vai para a lixeira, ainda conta) e tenta criar: recusado na op 1.
    const [{ id }] = await rows(db, 'select id from public.list_items where list_id = $1 limit 1', [list]);
    assertError(await apply(who, [{ op: 'item.delete', id }, mk(1000)]), 'limit_reached', 1);
    // Apagar + esvaziar a lixeira no mesmo lote libera a vaga.
    await ok(who, [{ op: 'item.delete', id }, { op: 'trash.empty' }, mk(1001)]);
    // Idempotência: recriar um id que já existe não esbarra no teto.
    const [{ id: existing }] = await rows(db, 'select id from public.list_items where list_id = $1 and deleted_at is null limit 1', [list]);
    await ok(who, [{ op: 'item.create', id: existing, listId: list, name: 'x', quantity: 1, unit: 'un' }]);
  });

  it('o teto da conta conta a lixeira de listas apagadas (itens delas)', async () => {
    const who = await createUser(db, 'lixo.conta', { status: 'active' });
    await bulk(who, 17, 295, true); // 5015 itens, todos em listas na lixeira
    const list = randomUUID();
    const r = await apply(who, [{ op: 'list.create', id: list, name: 'Nova' }, { op: 'item.create', id: randomUUID(), listId: list, name: 'x', quantity: 1, unit: 'un' }]);
    assertError(r, 'limit_reached', 1);
    assert.match(r.error.message, /5000 itens/);
  });
});

// ===========================================================================
describe('QA-21 · padrão global de privilégios das funções', () => {
  it('função nova do postgres no public, no app_private ou num schema novo não nasce executável por PUBLIC', async () => {
    await db.exec(`
      create schema qa21_extra;
      grant usage on schema qa21_extra to anon, authenticated;
      create function public.qa21_a() returns int language sql as 'select 1';
      create function app_private.qa21_b() returns int language sql as 'select 1';
      create function qa21_extra.qa21_c() returns int language sql as 'select 1';
    `);
    try {
      const r = await rows(
        db,
        `select p.proname,
                has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as authd,
                coalesce(array_to_string(p.proacl, ','), '') as acl
           from pg_proc p where p.proname in ('qa21_a', 'qa21_b', 'qa21_c') order by 1`,
      );
      for (const f of r) {
        assert.equal(f.anon, false, f.proname);
        assert.equal(f.authd, false, f.proname);
        assert.doesNotMatch(f.acl, /(^|,)=X/, `${f.proname}: EXECUTE para PUBLIC`);
      }
    } finally {
      await db.exec('drop schema qa21_extra cascade; drop function public.qa21_a(); drop function app_private.qa21_b();');
    }
  });

  it('o padrão global está gravado para o papel postgres', async () => {
    const d = await rows(
      db,
      `select pg_get_userbyid(defaclrole) as role, defaclnamespace, array_to_string(defaclacl, ',') as acl
         from pg_default_acl where defaclobjtype = 'f' and defaclnamespace = 0`,
    );
    const pg = d.find((x) => x.role === 'postgres');
    assert.ok(pg, JSON.stringify(d));
    assert.doesNotMatch(pg.acl, /(^|,)=X/);
  });
});
