// @ts-check
// Rotinas do pg_cron: inatividade (3 meses) e retenção do audit (6 meses).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, rows, asUser, asService } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const u = {};

/** @param {string} interval ex.: '4 months' */
const ago = async (interval) => (await rows(db, `select (now() - $1::interval)::text as t`, [interval]))[0].t;

await (async () => {
  db = await createDb();
  u.old = await createUser(db, 'sumido', { status: 'active', lastSeenAt: await ago('3 months 1 day') });
  u.recent = await createUser(db, 'ativo', { status: 'active', lastSeenAt: await ago('2 months 27 days') });
  u.neverOld = await createUser(db, 'nunca.entrou', { status: 'active', createdAt: await ago('5 months') });
  u.neverNew = await createUser(db, 'novato', { status: 'active', createdAt: await ago('10 days') });
  u.pendingOld = await createUser(db, 'pendente.velho', { status: 'pending', createdAt: await ago('1 year') });
  u.disabledAdm = await createUser(db, 'barrado', {
    status: 'disabled', disabledReason: 'admin', lastSeenAt: await ago('1 year'),
  });
  u.adminOld = await createUser(db, 'admin', { role: 'admin', status: 'active', lastSeenAt: await ago('1 year') });

  await db.query(`insert into auth.sessions (user_id) values ($1), ($1), ($2)`, [u.old, u.recent]);
  await db.query(`insert into public.admin_messages (sender_id, message) values ($1, 'meus dados')`, [u.old]);
})();

describe('job_disable_inactive', () => {
  it('desativa SÓ quem passou de 3 meses sem acesso', async () => {
    const [{ n }] = await rows(db, 'select public.job_disable_inactive() as n');
    assert.equal(n, 2);

    const st = Object.fromEntries(
      (await rows(db, 'select id, status, disabled_reason from public.profiles')).map((r) => [
        r.id, `${r.status}/${r.disabled_reason ?? '-'}`,
      ]),
    );
    assert.equal(st[u.old], 'disabled/inactivity');
    assert.equal(st[u.neverOld], 'disabled/inactivity');
    assert.equal(st[u.recent], 'active/-');
    assert.equal(st[u.neverNew], 'active/-');
    assert.equal(st[u.pendingOld], 'pending/-', 'pending não é mexido');
    assert.equal(st[u.disabledAdm], 'disabled/admin', 'motivo original preservado');
    assert.equal(st[u.adminOld], 'active/-', 'admin não é desativado por inatividade');
  });

  it('não apaga dados (usuário, profile e mensagens continuam)', async () => {
    assert.equal((await rows(db, 'select 1 from auth.users where id = $1', [u.old])).length, 1);
    assert.equal((await rows(db, 'select 1 from public.profiles where id = $1', [u.old])).length, 1);
    assert.equal((await rows(db, 'select 1 from public.admin_messages where sender_id = $1', [u.old])).length, 1);
  });

  it('derruba as sessões só de quem foi desativado', async () => {
    assert.deepEqual(await rows(db, 'select 1 from auth.sessions where user_id = $1', [u.old]), []);
    assert.equal((await rows(db, 'select 1 from auth.sessions where user_id = $1', [u.recent])).length, 1);
  });

  it('registra inactivity_disable no audit_log', async () => {
    const ev = await rows(db, `select target_id from public.audit_log where event = 'inactivity_disable' order by target_id`);
    assert.deepEqual(ev.map((r) => r.target_id).sort(), [u.old, u.neverOld].sort());
  });

  it('o usuário desativado deixa de passar em is_active_user()', async () => {
    const [r] = await asUser(db, u.old, (d) => rows(d, 'select public.is_active_user() as ok'));
    assert.equal(r.ok, false);
  });

  it('é idempotente (rodar de novo não desativa ninguém)', async () => {
    const [{ n }] = await rows(db, 'select public.job_disable_inactive() as n');
    assert.equal(n, 0);
  });

  it('service_role e usuários não executam a rotina', async () => {
    await assert.rejects(asService(db, (d) => d.query('select public.job_disable_inactive()')), /permission denied/);
    await assert.rejects(asUser(db, u.adminOld, (d) => d.query('select public.job_disable_inactive()')), /permission denied/);
  });
});

describe('job_purge_audit', () => {
  it('apaga audit com mais de 6 meses e mantém o resto', async () => {
    await db.query(
      `insert into public.audit_log (event, created_at) values
         ('login_ok', now() - interval '6 months 1 day'),
         ('login_fail', now() - interval '1 year'),
         ('login_ok', now() - interval '5 months 29 days')`,
    );
    const before = (await rows(db, 'select count(*)::int as n from public.audit_log'))[0].n;
    const [{ n }] = await rows(db, 'select public.job_purge_audit() as n');
    assert.equal(n, 2);
    const after = (await rows(db, 'select count(*)::int as n from public.audit_log'))[0].n;
    assert.equal(after, before - 2);
    assert.deepEqual(await rows(db, `select 1 from public.audit_log where created_at < now() - interval '6 months'`), []);
  });

  it('limpa contadores de login velhos, mas preserva bloqueio vigente', async () => {
    await db.query(
      `insert into public.login_attempts (kind, key, failures, updated_at, locked_until) values
         ('username', 'velho', 2, now() - interval '2 days', null),
         ('username', 'travado', 5, now() - interval '2 days', now() + interval '5 minutes'),
         ('ip', $1, 1, now(), null)`,
      ['c'.repeat(64)],
    );
    await rows(db, 'select public.job_purge_audit()');
    const left = await rows(db, 'select key from public.login_attempts order by key');
    assert.deepEqual(left.map((r) => r.key), ['c'.repeat(64), 'travado']);
  });

  it('não é executável por clientes nem service_role', async () => {
    await assert.rejects(asService(db, (d) => d.query('select public.job_purge_audit()')), /permission denied/);
  });
});

describe('agendamento (0006)', () => {
  it('sem pg_cron (PGlite) a migration não falha e não cria o schema cron', async () => {
    assert.deepEqual(await rows(db, `select 1 from pg_namespace where nspname = 'cron'`), []);
  });
});
