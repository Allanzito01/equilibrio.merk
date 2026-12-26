// @ts-check
// Estrutura: migrations aplicam, RLS ligado em tudo, padrão negar nos grants,
// trigger de profile pending.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, rows, DOMAIN, migrationFiles } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
await (async () => {
  db = await createDb();
})();

describe('migrations', () => {
  it('seguem o padrão NNNN_nome.sql e aplicam do zero', () => {
    assert.deepEqual(migrationFiles(), [
      '0001_profiles_and_helpers.sql',
      '0002_audit_log.sql',
      '0003_login_attempts.sql',
      '0004_admin_messages.sql',
      '0005_jobs.sql',
      '0006_cron_schedule.sql',
      '0007_edge_support.sql',
      '0008_qa_fixes.sql',
      '0009_message_retention.sql',
      '0010_shopping_lists.sql',
      '0011_apply_list_ops.sql',
      '0012_list_trash_and_export.sql',
      '0013_p2_qa_fixes.sql',
      '0014_batch_too_large.sql',
      '0015_markets_prices.sql',
      '0016_p3_qa_fixes.sql',
      '0017_share_links.sql',
      '0018_p4_qa_fixes.sql',
      '0019_item_categories.sql',
      '0020_item_unavailable.sql',
    ]);
  });

  it('cria as tabelas das Partes 0/1, 2, 3 e 4', async () => {
    const t = await rows(db, `select tablename from pg_tables where schemaname = 'public' order by 1`);
    assert.deepEqual(t.map((r) => r.tablename), [
      'admin_messages', 'audit_log', 'item_category_memory', 'list_items', 'list_sections', 'login_attempts', 'markets', 'price_points', 'profiles', 'purchases', 'rate_limits', 'share_links', 'share_sessions', 'shopping_lists',
    ]);
  });
});

describe('padrão negar', () => {
  it('RLS está ligado em TODAS as tabelas do schema public', async () => {
    const off = await rows(
      db,
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`,
    );
    assert.deepEqual(off, []);
  });

  it('anon não tem NENHUM privilégio em tabelas do public', async () => {
    const g = await rows(
      db,
      `select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'anon' and table_schema = 'public'`,
    );
    assert.deepEqual(g, []);
  });

  it('authenticated só tem SELECT nas tabelas da Parte 0/1; nas de listas, a escrita que a RPC invoker precisa', async () => {
    const g = await rows(
      db,
      `select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs
         from information_schema.role_table_grants
        where grantee = 'authenticated' and table_schema = 'public' group by 1 order by 1`,
    );
    // A escrita nas tabelas de listas só funciona DENTRO de apply_list_ops
    // (trigger list_guard; ver lists.test.mjs). purchases não tem UPDATE;
    // price_points só SELECT + o INSERT do list.finalize (Parte 3, markets-prices.test.mjs).
    assert.deepEqual(g, [
      { table_name: 'admin_messages', privs: 'SELECT' },
      { table_name: 'audit_log', privs: 'SELECT' },
      // 0019: só leitura; a escrita é do trigger de list_items (definer).
      { table_name: 'item_category_memory', privs: 'SELECT' },
      { table_name: 'list_items', privs: 'DELETE,INSERT,SELECT,UPDATE' },
      { table_name: 'list_sections', privs: 'DELETE,INSERT,SELECT,UPDATE' },
      { table_name: 'markets', privs: 'DELETE,INSERT,SELECT,UPDATE' },
      { table_name: 'price_points', privs: 'INSERT,SELECT' },
      { table_name: 'profiles', privs: 'SELECT' },
      { table_name: 'purchases', privs: 'DELETE,INSERT,SELECT' },
      { table_name: 'shopping_lists', privs: 'DELETE,INSERT,SELECT,UPDATE' },
    ]);
  });

  it('login_attempts não é visível nem para authenticated', async () => {
    const g = await rows(
      db,
      `select has_table_privilege('authenticated', 'public.login_attempts', 'select') as sel`,
    );
    assert.equal(g[0].sel, false);
  });

  it('anon não executa nenhuma função do public; authenticated só is_active_user/is_admin/apply_list_ops e as leituras das Partes 3 e 4', async () => {
    const f = await rows(
      db,
      `select p.proname,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as authd
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' order by 1`,
    );
    assert.ok(f.length >= 10);
    assert.deepEqual(f.filter((r) => r.anon).map((r) => r.proname), []);
    // 0019: item_categories (leitura, invoker).
    assert.deepEqual(f.filter((r) => r.authd).map((r) => r.proname), ['apply_list_ops', 'is_active_user', 'is_admin', 'item_categories', 'item_suggestions', 'price_summary', 'share_status']);
  });

  it('tabelas criadas depois também nascem sem grant para anon/authenticated', async () => {
    await db.exec('create table public.parte2_probe (id int)');
    const g = await rows(
      db,
      `select grantee from information_schema.role_table_grants
        where table_name = 'parte2_probe' and grantee in ('anon', 'authenticated')`,
    );
    await db.exec('drop table public.parte2_probe');
    assert.deepEqual(g, []);
  });

  it('funções SECURITY DEFINER fixam search_path vazio', async () => {
    const f = await rows(
      db,
      `select p.proname, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef`,
    );
    assert.ok(f.length >= 4);
    for (const r of f) assert.deepEqual(r.proconfig, ['search_path=""'], r.proname);
  });
});

describe('trigger de novo usuário', () => {
  it('cria profile pending/user com username vindo do e-mail sintético', async () => {
    const id = await createUser(db, 'maria.silva');
    const [p] = await rows(db, 'select * from public.profiles where id = $1', [id]);
    assert.equal(p.username, 'maria.silva');
    assert.equal(p.role, 'user');
    assert.equal(p.status, 'pending');
    assert.equal(p.must_change_password, false);
    assert.equal(p.disabled_reason, null);
  });

  it('ignora metadados do cliente (não dá para se cadastrar como admin/active)', async () => {
    const res = await rows(
      db,
      `insert into auth.users (email, raw_user_meta_data, raw_app_meta_data)
       values ($1, '{"role":"admin","status":"active","username":"root"}', '{"role":"admin"}') returning id`,
      ['espertinho' + DOMAIN],
    );
    const [p] = await rows(db, 'select username, role, status from public.profiles where id = $1', [res[0].id]);
    assert.deepEqual(p, { username: 'espertinho', role: 'user', status: 'pending' });
  });

  it('recusa e-mail fora do domínio sintético', async () => {
    await assert.rejects(
      db.query(`insert into auth.users (email) values ('alguem@gmail.com')`),
      /fora do domínio sintético/,
    );
    await assert.rejects(db.query(`insert into auth.users (email) values (null)`), /fora do domínio sintético/);
    await assert.rejects(db.query(`insert into auth.users (email) values ($1)`, [DOMAIN]), /fora do domínio/);
  });

  for (const bad of ['ab', '.abc', 'abc.', 'a..b', 'com espaco', 'acentuação', 'x'.repeat(31), 'a+b']) {
    it(`recusa username inválido: ${JSON.stringify(bad)}`, async () => {
      await assert.rejects(
        db.query('insert into auth.users (email) values ($1)', [bad + DOMAIN]),
        /profiles_username_format|fora do domínio/,
      );
    });
  }

  it('aceita username nos limites (3 e 30 chars, . _ -)', async () => {
    await createUser(db, 'abc');
    await createUser(db, 'a_b-c.d9');
    await createUser(db, 'y'.repeat(30));
  });

  it('username é único sem diferenciar maiúsculas (e-mail é normalizado)', async () => {
    await createUser(db, 'joana');
    await assert.rejects(db.query('insert into auth.users (email) values ($1)', ['JOANA' + DOMAIN]));
  });

  it('status disabled exige motivo e os demais não aceitam motivo', async () => {
    const id = await createUser(db, 'consist');
    await assert.rejects(
      db.query(`update public.profiles set status = 'disabled' where id = $1`, [id]),
      /profiles_disabled_consistency/,
    );
    await assert.rejects(
      db.query(`update public.profiles set disabled_reason = 'admin' where id = $1`, [id]),
      /profiles_disabled_consistency/,
    );
  });

  it('excluir o usuário apaga o profile (cascata)', async () => {
    const id = await createUser(db, 'vai.sair');
    await db.query('delete from auth.users where id = $1', [id]);
    assert.deepEqual(await rows(db, 'select 1 from public.profiles where id = $1', [id]), []);
  });
});
