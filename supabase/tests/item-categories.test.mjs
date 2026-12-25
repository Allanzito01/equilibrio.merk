// @ts-check
// 0019 · Grupos automáticos: memória por conta "item → grupo" (item_category_memory).
// Aprende quando o dono cria um item numa sublista ou o move para outra; leitura pela
// RPC item_categories(); só o dono lê; ninguém do PostgREST escreve; teto de 2000;
// nomes limpos como os de sublista (1 a 40); export e exclusão da conta.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate, migrationFiles } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
const db = await createDb();
const u = {
  a: await createUser(db, 'dona.grupos', { status: 'active' }),
  b: await createUser(db, 'outro.grupos', { status: 'active' }),
  admin: await createUser(db, 'admin.grupos', { role: 'admin', status: 'active' }),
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
/** Lista com as sublistas dadas; devolve os ids. @param {string} who @param {string[]} sections */
async function newList(who, sections) {
  const list = randomUUID();
  const ids = sections.map(() => randomUUID());
  await ok(who, [
    { op: 'list.create', id: list, name: 'Compras' },
    ...sections.map((name, i) => ({ op: 'section.create', id: ids[i], listId: list, name })),
  ]);
  return { list, sections: ids };
}
/** @param {string} who */
const memory = (who) => rows(db, 'select item_key, group_name, subgroup_name, hits from public.item_category_memory where owner_id = $1 order by item_key', [who]);
/** @param {string} who @param {string} key */
const one = async (who, key) => (await rows(db, 'select item_key, group_name, subgroup_name, hits, updated_at from public.item_category_memory where owner_id = $1 and item_key = $2', [who, key]))[0];
/** @param {string} who */
const fresh = (who) => db.query('delete from public.item_category_memory where owner_id = $1', [who]);
const item = (/** @type {string} */ listId, /** @type {string|null} */ sectionId, /** @type {string} */ name) => ({
  op: 'item.create', id: randomUUID(), listId, ...(sectionId ? { sectionId } : {}), name, quantity: 1, unit: 'un',
});

describe('aprendizado (dono, apply_list_ops)', () => {
  it('criar numa sublista ensina o grupo; criar de novo soma hits; sem sublista não ensina', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Limpeza', 'Padaria']);
    await ok(u.a, [item(l.list, l.sections[0], 'Sabão em Pó'), item(l.list, l.sections[1], 'Pão francês'), item(l.list, null, 'Queijo')]);
    assert.deepEqual(await memory(u.a), [
      { item_key: 'pao frances', group_name: 'Padaria', subgroup_name: null, hits: 1 },
      { item_key: 'sabao em po', group_name: 'Limpeza', subgroup_name: null, hits: 1 },
    ]);
    // Outra lista, mesmo item (grafia diferente, mesma chave): hits 2.
    const l2 = await newList(u.a, ['Limpeza']);
    await ok(u.a, [item(l2.list, l2.sections[0], '  SABÃO   em pó ')]);
    assert.equal((await one(u.a, 'sabao em po')).hits, 2);
  });

  it('mover para outra sublista troca o grupo e soma hits; mesma sublista ou outros campos não mexem', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Frios', 'Laticínios']);
    const it1 = item(l.list, l.sections[0], 'Queijo prato');
    await ok(u.a, [it1]);
    await db.query(`update public.item_category_memory set subgroup_name = 'Queijos' where owner_id = $1`, [u.a]);
    const before = await one(u.a, 'queijo prato');
    await ok(u.a, [{ op: 'item.update', id: it1.id, sectionId: l.sections[0], checked: true, priceCents: 999, name: 'Queijo prato' }]);
    assert.deepEqual(await one(u.a, 'queijo prato'), before, 'mesma sublista: nada muda');
    await ok(u.a, [{ op: 'item.update', id: it1.id, sectionId: l.sections[1] }]);
    const after = await one(u.a, 'queijo prato');
    assert.deepEqual([after.group_name, after.subgroup_name, after.hits], ['Laticínios', null, 2], 'grupo novo: o subgrupo antigo sai');
    // Tirar da sublista não ensina nem apaga.
    await ok(u.a, [{ op: 'item.update', id: it1.id, sectionId: null }]);
    assert.deepEqual([(await one(u.a, 'queijo prato')).group_name, (await one(u.a, 'queijo prato')).hits], ['Laticínios', 2]);
  });

  it('reenvio do mesmo item.create (fila offline) não conta duas vezes; restaurar não ensina', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Bebidas']);
    const it1 = item(l.list, l.sections[0], 'Suco de uva');
    await ok(u.a, [it1]);
    await ok(u.a, [it1]);
    assert.equal((await one(u.a, 'suco de uva')).hits, 1);
    await ok(u.a, [{ op: 'item.delete', id: it1.id }]);
    await ok(u.a, [{ op: 'item.restore', id: it1.id }]);
    assert.equal((await one(u.a, 'suco de uva')).hits, 1);
  });

  it('o grupo é o nome da sublista no banco: limpo (sem marcas de direção) e cortado em 40', async () => {
    await fresh(u.a);
    const long = `${'Produtos de limpeza pesada e '.padEnd(39, 'x')} mais coisas`; // 51 caracteres; o corte em 40 cai num espaço
    assert.equal(long.length <= 60, true);
    const l = await newList(u.a, ['\u202eLimpeza\u2066  geral\u00a0', long]);
    await ok(u.a, [item(l.list, l.sections[0], 'Água sanitária'), item(l.list, l.sections[1], 'Desinfetante')]);
    assert.equal((await one(u.a, 'agua sanitaria')).group_name, 'Limpeza geral');
    const g = (await one(u.a, 'desinfetante')).group_name;
    assert.equal(g, long.slice(0, 40).trimEnd());
    assert.ok(g.length <= 40 && g === g.trim());
  });

  it('item sem chave (só pontuação) não ensina', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Diversos']);
    await ok(u.a, [item(l.list, l.sections[0], '...')]);
    assert.deepEqual(await memory(u.a), []);
  });
});

describe('teto de 2000 por conta', () => {
  it('a linha nova entra e sai a de menor hits (no empate, a mais antiga); chave conhecida não apaga nada', async () => {
    const who = await createUser(db, `teto.${randomUUID().slice(0, 6)}`, { status: 'active' });
    // 2000 linhas: hits 5, exceto 'item 0007' (hits 2, antiga) e 'item 0008' (hits 2, recente).
    await db.query(`
      insert into public.item_category_memory (owner_id, item_key, group_name, hits, updated_at)
      select $1, 'item ' || lpad(g::text, 4, '0'), 'Grupo', case when g in (7, 8) then 2 else 5 end,
             case when g = 7 then now() - interval '30 days' else now() - interval '1 day' end
        from generate_series(1, 2000) g`, [who]);
    const l = await newList(who, ['Novos']);
    await ok(who, [item(l.list, l.sections[0], 'Item novo')]);
    const [{ n }] = await rows(db, 'select count(*)::int n from public.item_category_memory where owner_id = $1', [who]);
    assert.equal(n, 2000);
    assert.ok(await one(who, 'item novo'), 'a recém-aprendida fica');
    assert.equal(await one(who, 'item 0007'), undefined, 'saiu a de menor hits e mais antiga');
    assert.ok(await one(who, 'item 0008'));
    // Chave que já existe: só soma hits, nada sai.
    await ok(who, [item(l.list, l.sections[0], 'Item 0008')]);
    assert.equal((await one(who, 'item 0008')).hits, 3);
    assert.equal((await rows(db, 'select count(*)::int n from public.item_category_memory where owner_id = $1', [who]))[0].n, 2000);
  });

  it('um lote de 200 itens novos numa conta cheia mantém 2000 e guarda os 200 novos', async () => {
    const who = await createUser(db, `lote.${randomUUID().slice(0, 6)}`, { status: 'active' });
    await db.query(`
      insert into public.item_category_memory (owner_id, item_key, group_name, hits, updated_at)
      select $1, 'velho ' || g, 'Grupo', 1, now() - interval '2 days' from generate_series(1, 2000) g`, [who]);
    const l = await newList(who, ['Lote']);
    await ok(who, Array.from({ length: 199 }, (_, i) => item(l.list, l.sections[0], `Novo ${i}`)));
    const [{ n, novos }] = await rows(db, `select count(*)::int n, count(*) filter (where item_key like 'novo %')::int novos
                                            from public.item_category_memory where owner_id = $1`, [who]);
    assert.deepEqual([n, novos], [2000, 199]);
  });
});

describe('quem lê e quem escreve', () => {
  it('outra conta e o admin não leem; ninguém do PostgREST escreve; anon sem acesso', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Frios']);
    await ok(u.a, [item(l.list, l.sections[0], 'Presunto')]);
    for (const who of [u.b, u.admin]) {
      assert.deepEqual(await asUser(db, who, (d) => rows(d, 'select * from public.item_category_memory')), [], who);
      const [{ r }] = await asUser(db, who, (d) => rows(d, 'select public.item_categories() as r'));
      assert.equal(JSON.stringify(r).includes('presunto'), false, who);
    }
    const [{ r }] = await asUser(db, u.a, (d) => rows(d, 'select public.item_categories() as r'));
    assert.deepEqual(r.map((/** @type {any} */ x) => [x.itemKey, x.group, x.subgroup, x.hits]), [['presunto', 'Frios', null, 1]]);
    assert.ok(r[0].updatedAt);
    for (const who of [u.a, u.b]) {
      for (const sql of [
        `insert into public.item_category_memory (owner_id, item_key, group_name) values ('${who}', 'x', 'Y')`,
        `update public.item_category_memory set group_name = 'Hack' where owner_id = '${u.a}'`,
        `delete from public.item_category_memory where owner_id = '${u.a}'`,
      ]) await assert.rejects(asUser(db, who, (d) => d.query(sql)), /permission denied/, sql);
    }
    for (const sql of [
      `insert into public.item_category_memory (owner_id, item_key, group_name) values ('${u.a}', 'x', 'Y')`,
      `update public.item_category_memory set group_name = 'Hack'`,
    ]) await assert.rejects(asService(db, (d) => d.query(sql)), /permission denied/, sql);
    await assert.rejects(asAnon(db, (d) => d.query('select * from public.item_category_memory')), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query('select public.item_categories()')), /permission denied/);
    assert.equal((await one(u.a, 'presunto')).group_name, 'Frios');
  });

  it('conta pendente, desativada ou com senha provisória: item_categories recusa e o SELECT não vê nada', async () => {
    const who = await createUser(db, `inativa.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const l = await newList(who, ['Frios']);
    await ok(who, [item(l.list, l.sections[0], 'Mortadela')]);
    for (const set of [`status = 'pending'`, `status = 'disabled', disabled_reason = 'admin'`, `must_change_password = true`]) {
      await db.query(`update public.profiles set ${set} where id = $1`, [who]);
      await assert.rejects(asUser(db, who, (d) => d.query('select public.item_categories()')), /conta sem acesso/, set);
      assert.deepEqual(await asUser(db, who, (d) => rows(d, 'select * from public.item_category_memory')), [], set);
      await db.query(`update public.profiles set status = 'active', disabled_reason = null, must_change_password = false where id = $1`, [who]);
    }
  });

  it('o comprador do link compartilhado não ensina a memória do dono', async () => {
    await fresh(u.a);
    const l = await newList(u.a, ['Hortifruti']);
    const created = await ok(u.a, [{ op: 'share.create', id: randomUUID(), listId: l.list }]);
    const h = (/** @type {string} */ s) => createHash('sha256').update(s).digest('hex');
    const token = randomBytes(32).toString('base64url');
    const [{ r: opened }] = await asService(db, (d) => rows(d, 'select public.share_open($1, $2, $3) as r', [h(created.shareCode), h(token), null]));
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const it1 = item(l.list, l.sections[0], 'Banana');
    const [{ r }] = await asService(db, (d) => rows(d, 'select public.share_ops($1, $2::jsonb) as r', [h(token), JSON.stringify([it1])]));
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual(await memory(u.a), []);
    // O dono movendo o item depois ensina normalmente.
    const s2 = randomUUID();
    await ok(u.a, [{ op: 'section.create', id: s2, listId: l.list, name: 'Frutas' }, { op: 'item.update', id: it1.id, sectionId: s2 }]);
    assert.equal((await one(u.a, 'banana')).group_name, 'Frutas');
  });

  it('as CHECKs barram grupo sujo, vazio ou acima de 40, mesmo para o superusuário', async () => {
    for (const [g, sg] of [['\u202eLimpeza', null], ['', null], [' Limpeza', null], ['x'.repeat(41), null], ['Ok', 'y'.repeat(41)], ['Ok', 'a  b']]) {
      await assert.rejects(
        db.query('insert into public.item_category_memory (owner_id, item_key, group_name, subgroup_name) values ($1, $2, $3, $4)', [u.b, `k${randomUUID()}`, g, sg]),
        /check constraint/, JSON.stringify([g, sg]),
      );
    }
    await assert.rejects(db.query(`insert into public.item_category_memory (owner_id, item_key, group_name, hits) values ($1, 'k', 'Ok', 0)`, [u.b]), /check constraint/);
  });

  it('grants: item_categories só para authenticated; o trigger e a limpeza do nome para ninguém', async () => {
    const fns = await rows(db, `
      select n.nspname || '.' || p.proname f, p.prosecdef d, p.proconfig cfg,
             has_function_privilege('anon', p.oid, 'execute') anon,
             has_function_privilege('authenticated', p.oid, 'execute') authd,
             has_function_privilege('service_role', p.oid, 'execute') svc
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where p.proname in ('item_categories', 'list_items_learn_category', 'category_name') order by 1`);
    assert.deepEqual(fns.map((f) => [f.f, f.d, f.anon, f.authd, f.svc]), [
      ['app_private.category_name', false, false, false, false],
      ['public.item_categories', false, false, true, false],
      ['public.list_items_learn_category', true, false, false, false],
    ]);
    for (const f of fns) assert.deepEqual(f.cfg, ['search_path=""'], f.f);
  });
});

describe('cascata e semente', () => {
  it('apagar a conta (profiles) apaga a memória; a da outra conta fica', async () => {
    const who = await createUser(db, `cascata.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const l = await newList(who, ['Frios']);
    await ok(who, [item(l.list, l.sections[0], 'Salame')]);
    await ok(u.b, [item((await newList(u.b, ['Frios'])).list, null, 'x')]);
    const lb = await newList(u.b, ['Frios']);
    await ok(u.b, [item(lb.list, lb.sections[0], 'Salame')]);
    await db.query('delete from auth.users where id = $1', [who]);
    assert.deepEqual(await memory(who), []);
    assert.ok(await one(u.b, 'salame'));
  });

  it('a 0019 semeia a memória com os itens que já estavam em sublistas', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const here = dirname(fileURLToPath(import.meta.url));
    const old = new PGlite();
    await old.exec(readFileSync(join(here, 'support', 'supabase-stub.sql'), 'utf8'));
    const files = migrationFiles();
    for (const f of files.filter((x) => x < '0019')) await old.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
    const who = await createUser(old, 'antiga.grupos', { status: 'active' });
    const list = randomUUID();
    const [frios, limpeza, lixo] = [randomUUID(), randomUUID(), randomUUID()];
    await resetListOpsRate(old);
    const [r] = await asUser(old, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify([
      { op: 'list.create', id: list, name: 'Mercado' },
      { op: 'section.create', id: frios, listId: list, name: 'Frios' },
      { op: 'section.create', id: limpeza, listId: list, name: 'Limpeza' },
      { op: 'section.create', id: lixo, listId: list, name: 'Apagada' },
      item(list, frios, 'Queijo'), item(list, frios, 'queijo'), item(list, limpeza, 'Detergente'),
      item(list, null, 'Pão'), item(list, lixo, 'Fósforo'),
      { op: 'section.delete', id: lixo },
    ])]));
    assert.equal(r.r.ok, true, JSON.stringify(r.r));
    for (const f of files.filter((x) => x >= '0019')) await old.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));
    const got = await rows(old, 'select item_key, group_name, hits from public.item_category_memory where owner_id = $1 order by item_key', [who]);
    assert.deepEqual(got, [
      { item_key: 'detergente', group_name: 'Limpeza', hits: 1 },
      { item_key: 'queijo', group_name: 'Frios', hits: 2 },
    ]);
    await old.close();
  });
});
