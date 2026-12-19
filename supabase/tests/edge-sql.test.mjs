// @ts-check
// Migration 0007: rate_limits, funções de apoio e o hook Custom Access Token.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, rows, as, asService, asUser, HASH_A } from './support/db.mjs';

const db = await createDb();
/** @param {any} who @param {string} sql @param {any[]} [p] */
const q = (who, sql, p) => as(db, who, (d) => rows(d, sql, p));
const authAdmin = /** @type {any} */ ({ role: 'supabase_auth_admin' });

describe('rate_limit_hit', () => {
  it('permite até o máximo na janela e depois recusa', async () => {
    const hit = async () => (await asService(db, (d) => rows(d, `select public.rate_limit_hit('t', 'k1', 3, 3600) as ok`)))[0].ok;
    assert.deepEqual([await hit(), await hit(), await hit(), await hit()], [true, true, true, false]);
  });

  it('janela vencida recomeça', async () => {
    await db.query(`update public.rate_limits set window_start = now() - interval '2 hours' where key = 'k1'`);
    const [{ ok }] = await asService(db, (d) => rows(d, `select public.rate_limit_hit('t', 'k1', 3, 3600) as ok`));
    assert.equal(ok, true);
  });

  it('parâmetros inválidos dão erro; clientes não acessam', async () => {
    await assert.rejects(asService(db, (d) => d.query(`select public.rate_limit_hit('t', 'k', 0, 60)`)), /parâmetros inválidos/);
    const id = await createUser(db, 'curioso', { status: 'active' });
    await assert.rejects(asUser(db, id, (d) => d.query(`select public.rate_limit_hit('t', 'k', 9, 60)`)), /permission denied/);
    await assert.rejects(asUser(db, id, (d) => d.query(`select * from public.rate_limits`)), /permission denied/);
  });

  it('job_purge_audit também limpa rate_limits velhos', async () => {
    await db.query(`insert into public.rate_limits (bucket, key, window_start, hits) values ('t', 'velho', now() - interval '3 days', 1)`);
    await db.query('select public.job_purge_audit()');
    assert.deepEqual(await rows(db, `select 1 from public.rate_limits where key = 'velho'`), []);
    assert.equal((await rows(db, `select 1 from public.rate_limits where key = 'k1'`)).length, 1);
  });
});

describe('custom_access_token_hook', () => {
  /** @param {string} userId */
  const event = (userId) => JSON.stringify({ user_id: userId, claims: { sub: userId, role: 'authenticated', aal: 'aal1' }, authentication_method: 'password' });
  /** @param {string} userId */
  const run = async (userId) => (await q(authAdmin, 'select public.custom_access_token_hook($1::jsonb) as out', [event(userId)]))[0].out;

  it('conta ativa: devolve as claims intactas e marca last_seen_at', async () => {
    const id = await createUser(db, 'ativa', { status: 'active' });
    const out = await run(id);
    assert.deepEqual(out, { claims: { sub: id, role: 'authenticated', aal: 'aal1' } });
    const [p] = await rows(db, 'select last_seen_at from public.profiles where id = $1', [id]);
    assert.ok(p.last_seen_at instanceof Date);
  });

  it('last_seen_at é gravado no máximo 1x por hora', async () => {
    const id = await createUser(db, 'frequente', { status: 'active' });
    await db.query(`update public.profiles set last_seen_at = now() - interval '10 minutes' where id = $1`, [id]);
    const [before] = await rows(db, 'select last_seen_at from public.profiles where id = $1', [id]);
    await run(id);
    const [after] = await rows(db, 'select last_seen_at from public.profiles where id = $1', [id]);
    assert.equal(after.last_seen_at.getTime(), before.last_seen_at.getTime());
  });

  it('pending, disabled e sem profile: recusa a emissão do token', async () => {
    const pend = await createUser(db, 'na.fila', { status: 'pending' });
    const off = await createUser(db, 'barrada', { status: 'disabled' });
    for (const id of [pend, off, '00000000-0000-0000-0000-000000000000']) {
      assert.deepEqual(await run(id), { error: { http_code: 403, message: 'account_not_active' } });
    }
  });

  it('a renovação de sessão de quem usa o app conta como acesso (rotina de inatividade não o pega)', async () => {
    const id = await createUser(db, 'so.renova', { status: 'active', lastSeenAt: new Date(Date.now() - 100 * 86400000).toISOString() });
    await run(id);
    await db.query('select public.job_disable_inactive()');
    const [p] = await rows(db, 'select status from public.profiles where id = $1', [id]);
    assert.equal(p.status, 'active');
  });

  it('só o supabase_auth_admin executa o hook', async () => {
    const id = await createUser(db, 'quer.hook', { status: 'active' });
    for (const who of [{ role: 'anon' }, { role: 'authenticated', sub: id }, { role: 'service_role' }]) {
      await assert.rejects(q(who, 'select public.custom_access_token_hook($1::jsonb)', [event(id)]), /permission denied/, who.role);
    }
  });
});

describe('funções de apoio às Edge Functions', () => {
  it('count_pending_profiles', async () => {
    const [{ n }] = await asService(db, (d) => rows(d, 'select public.count_pending_profiles() as n'));
    const [{ m }] = await rows(db, `select count(*)::int m from public.profiles where status = 'pending'`);
    assert.equal(n, m);
  });

  it('admin_revoke_other_sessions mantém só a sessão indicada', async () => {
    const id = await createUser(db, 'tres.sessoes', { status: 'active' });
    const s = await rows(db, 'insert into auth.sessions (user_id) values ($1), ($1), ($1) returning id', [id]);
    const [{ n }] = await asService(db, (d) => rows(d, 'select public.admin_revoke_other_sessions($1, $2) as n', [id, s[1].id]));
    assert.equal(n, 2);
    assert.deepEqual((await rows(db, 'select id from auth.sessions where user_id = $1', [id])).map((r) => r.id), [s[1].id]);
  });

  it('admin_audit_feed: ordem, paginação, limite e username junto', async () => {
    const id = await createUser(db, 'auditado', { status: 'active', role: 'admin' });
    for (let i = 0; i < 5; i++) await db.query(`insert into public.audit_log (event, target_id, ip_hash) values ('login_fail', $1, $2)`, [id, HASH_A]);
    const page = await asService(db, (d) => rows(d, 'select * from public.admin_audit_feed(2, null)'));
    assert.equal(page.length, 2);
    assert.ok(Number(page[0].id) > Number(page[1].id));
    assert.equal(page[0].target_username, 'auditado');
    assert.equal(page[0].target_role, 'admin');
    const next = await asService(db, (d) => rows(d, 'select * from public.admin_audit_feed(2, $1)', [page[1].id]));
    assert.ok(Number(next[0].id) < Number(page[1].id));
    const capped = await asService(db, (d) => rows(d, 'select * from public.admin_audit_feed(100000, null)'));
    assert.ok(capped.length <= 200);
  });

  it('feeds e funções de apoio não são acessíveis por clientes', async () => {
    const id = await createUser(db, 'nao.admin', { status: 'active' });
    for (const sql of [
      'select * from public.admin_audit_feed(10, null)',
      'select * from public.admin_messages_feed(10)',
      'select public.count_pending_profiles()',
      `select public.admin_revoke_other_sessions('${id}', null)`,
    ]) {
      await assert.rejects(asUser(db, id, (d) => d.query(sql)), /permission denied/, sql);
    }
  });
});
