// @ts-check
// Retenção das mensagens ao administrador (migration 0009): 6 meses após a
// última atividade (envio ou resposta, o que for mais recente).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { as, createDb, createUser, rows } from './support/db.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const m = {};
let user = '';
let purged = 0;

/** @param {string} label @param {string|null} sender @param {string} sentAgo @param {string|null} [repliedAgo] */
async function msg(label, sender, sentAgo, repliedAgo = null) {
  const [r] = await rows(
    db,
    `insert into public.admin_messages (sender_id, message, status, reply, replied_at, created_at)
     values ($1, $2, $3, $4, case when $5::text is null then null else now() - $5::interval end, now() - $6::interval)
     returning id`,
    [sender, label, repliedAgo ? 'answered' : 'open', repliedAgo ? 'resposta' : null, repliedAgo, sentAgo],
  );
  m[label] = r.id;
}

await (async () => {
  db = await createDb();
  user = await createUser(db, 'ana');
  await msg('anonima_velha', null, '6 months 1 day');
  await msg('anonima_exata', null, '6 months');
  await msg('usuario_velha', user, '1 year');
  await msg('respondida_velha', user, '1 year', '7 months');
  await msg('nova', null, '5 months 29 days');
  await msg('usuario_nova', user, '1 day');
  await msg('respondida_recente', null, '1 year', '10 days');
  await msg('usuario_respondida_recente', user, '8 months', '5 months');
  purged = (await rows(db, 'select public.job_purge_old_messages() as n'))[0].n;
})();

const left = async () => (await rows(db, 'select message from public.admin_messages order by message')).map((r) => r.message);

describe('job_purge_old_messages (0009)', () => {
  it('apaga mensagens com 6 meses ou mais desde a última atividade (anônimas e de usuários)', async () => {
    assert.equal(purged, 4);
    const rest = await left();
    for (const gone of ['anonima_velha', 'anonima_exata', 'usuario_velha', 'respondida_velha']) {
      assert.ok(!rest.includes(gone), gone);
    }
  });

  it('mantém mensagens mais novas e as respondidas recentemente (a resposta renova o prazo)', async () => {
    assert.deepEqual(await left(), ['nova', 'respondida_recente', 'usuario_nova', 'usuario_respondida_recente']);
  });

  it('não mexe em contas nem no audit (só apaga mensagens)', async () => {
    assert.deepEqual(await rows(db, 'select count(*)::int as n from public.profiles where id = $1', [user]), [{ n: 1 }]);
    assert.deepEqual(await rows(db, 'select count(*)::int as n from public.audit_log'), [{ n: 0 }]);
  });

  it('é idempotente', async () => {
    assert.deepEqual(await rows(db, 'select public.job_purge_old_messages() as n'), [{ n: 0 }]);
  });

  it('excluir a conta continua apagando as mensagens dela na hora', async () => {
    await db.query('delete from auth.users where id = $1', [user]);
    assert.deepEqual(await left(), ['nova', 'respondida_recente']);
  });

  it('não é executável por anon, authenticated nem service_role', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await assert.rejects(
        as(db, { role: /** @type {any} */ (role) }, (d) => d.query('select public.job_purge_old_messages()')),
        /permission denied/,
        role,
      );
    }
  });

  it('a migration agenda a rotina diária no pg_cron (e não falha sem pg_cron)', async () => {
    const sql = readFileSync(join(here, '..', 'migrations', '0009_message_retention.sql'), 'utf8');
    assert.match(sql, /cron\.schedule\('equilibrio_purge_old_messages', '57 3 \* \* \*'/);
    assert.deepEqual(await rows(db, `select 1 from pg_namespace where nspname = 'cron'`), []);
  });
});
