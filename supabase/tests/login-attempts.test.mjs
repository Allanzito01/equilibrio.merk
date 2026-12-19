// @ts-check
// Bloqueio por força bruta: 5 falhas/username => 15 min; 20 falhas/IP => 15 min.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, rows, asService, asUser, createUser, HASH_A, HASH_B } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
await (async () => {
  db = await createDb();
})();

/** @param {string} user @param {string|null} ip */
const fail = (user, ip) =>
  asService(db, async (d) => (await rows(d, 'select public.login_register_failure($1, $2) as until', [user, ip]))[0].until);
/** @param {string} user @param {string|null} ip */
const status = (user, ip) =>
  asService(db, async (d) => (await rows(d, 'select public.login_lock_status($1, $2) as until', [user, ip]))[0].until);

describe('bloqueio por username', () => {
  it('4 falhas não bloqueiam; a 5ª bloqueia por ~15 min', async () => {
    for (let i = 1; i <= 4; i++) assert.equal(await fail('Carlos', HASH_A), null, `falha ${i}`);
    const until = await fail('carlos', HASH_A);
    assert.ok(until instanceof Date);
    const mins = (until.getTime() - Date.now()) / 60000;
    assert.ok(mins > 14 && mins <= 15.1, `bloqueio de ${mins} min`);
    assert.ok((await status('CARLOS', null)) instanceof Date, 'username normalizado para minúsculas');
  });

  it('falhas durante o bloqueio não estendem o prazo', async () => {
    const before = await status('carlos', null);
    await fail('carlos', HASH_A);
    assert.equal((await status('carlos', null)).getTime(), before.getTime());
  });

  it('bloqueio vencido recomeça a contagem do zero', async () => {
    await db.query(`update public.login_attempts set locked_until = now() - interval '1 second' where key = 'carlos'`);
    assert.equal(await status('carlos', null), null);
    assert.equal(await fail('carlos', HASH_B), null);
    const [r] = await rows(db, `select failures from public.login_attempts where key = 'carlos'`);
    assert.equal(r.failures, 1);
  });

  it('janela de 15 min vencida zera as falhas antigas', async () => {
    for (let i = 0; i < 4; i++) await fail('dora', HASH_B);
    await db.query(`update public.login_attempts set window_started_at = now() - interval '16 minutes' where key = 'dora'`);
    assert.equal(await fail('dora', HASH_B), null);
  });

  it('login correto zera o contador do username', async () => {
    for (let i = 0; i < 4; i++) await fail('eva', null);
    await asService(db, (d) => d.query(`select public.login_register_success('EVA')`));
    assert.equal(await fail('eva', null), null);
    const [r] = await rows(db, `select failures from public.login_attempts where key = 'eva'`);
    assert.equal(r.failures, 1);
  });

  it('username gigante não quebra a função (chave truncada em 64)', async () => {
    assert.equal(await fail('z'.repeat(5000), null), null);
  });
});

describe('bloqueio por IP', () => {
  it('20 falhas do mesmo ip_hash (usernames diferentes) bloqueiam o IP', async () => {
    const ip = 'd'.repeat(64);
    for (let i = 0; i < 19; i++) assert.equal(await fail(`alvo${i}`, ip), null, `falha ${i + 1}`);
    assert.ok((await fail('alvo19', ip)) instanceof Date);
    assert.ok((await status('qualquer.um', ip)) instanceof Date);
    assert.equal(await status('qualquer.um', 'e'.repeat(64)), null, 'outro IP segue livre');
  });
});

describe('acesso', () => {
  it('usuário logado não lê contadores nem chama as funções', async () => {
    const id = await createUser(db, 'curioso', { status: 'active' });
    await assert.rejects(asUser(db, id, (d) => d.query('select * from public.login_attempts')), /permission denied/);
    await assert.rejects(
      asUser(db, id, (d) => d.query(`select public.login_register_failure('x', null)`)),
      /permission denied/,
    );
    await assert.rejects(
      asUser(db, id, (d) => d.query(`select public.login_register_success('carlos')`)),
      /permission denied/,
    );
  });
});
