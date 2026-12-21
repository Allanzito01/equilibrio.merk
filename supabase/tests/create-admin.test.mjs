// @ts-check
// scripts/create-admin.mjs contra um "Supabase falso": cada chamada REST/Auth
// vira SQL no PGlite (como service_role, igual ao PostgREST), então o teste
// também exercita o trigger, a guarda de profiles e os grants reais.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDb, createUser, rows, asService, DOMAIN } from './support/db.mjs';
import {
  createAdmin,
  parseArgs,
  parseEnv,
  loadConfig,
  validateAdminPassword,
  validateSupabaseUrl,
  validateUsername,
  AdminScriptError,
} from '../../scripts/create-admin.mjs';

const URL_ = 'https://exemplo.supabase.co';
const KEY = 'service-role-key-de-teste';
const SECRET = 'sb_secret_teste.nao.e.chave.real';
const GOOD_PW = 'Cavalo-Bateria-Grampo-42';

/**
 * @param {import('@electric-sql/pglite').PGlite} db
 * @param {string} [key] a chave que o projeto aceita: JWT legada (apikey + Bearer) ou
 *   sb_secret_ (só apikey; no Bearer o gateway recusa)
 */
function fakeSupabase(db, key = KEY) {
  /** @type {string[]} */
  const calls = [];
  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const h = /** @type {Record<string, string>} */ (init.headers);
    calls.push(`${method} ${url.pathname}`);
    /** @param {number} status @param {unknown} body */
    const reply = (status, body) =>
      new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const okKey = key.startsWith('sb_secret_')
      ? h.apikey === key && h.Authorization === undefined
      : h.apikey === key && h.Authorization === `Bearer ${key}`;
    if (!okKey) return reply(401, { message: 'Invalid API key' });
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const p = url.pathname;
    const eq = (/** @type {string} */ k) => url.searchParams.get(k)?.replace(/^eq\./, '');

    try {
      if (method === 'GET' && p === '/rest/v1/profiles') {
        const r = await asService(db, (d) =>
          rows(d, 'select id, role, status, disabled_reason, must_change_password from public.profiles where username = $1', [
            eq('username'),
          ]),
        );
        return reply(200, r);
      }
      if (method === 'POST' && p === '/auth/v1/admin/users') {
        assert.equal(body.email_confirm, true);
        const exists = await rows(db, 'select 1 from auth.users where email = $1', [body.email]);
        if (exists.length) return reply(422, { msg: 'A user with this email address has already been registered' });
        const [u] = await rows(db, 'insert into auth.users (email, encrypted_password) values ($1, $2) returning id', [
          String(body.email).toLowerCase(),
          'fakehash:' + body.password,
        ]);
        return reply(200, { id: u.id, email: body.email });
      }
      const put = /^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/.exec(p);
      if (method === 'PUT' && put) {
        await db.query('update auth.users set encrypted_password = $2 where id = $1', [put[1], 'fakehash:' + body.password]);
        return reply(200, { id: put[1] });
      }
      if (method === 'PATCH' && p === '/rest/v1/profiles') {
        await asService(db, (d) =>
          d.query(
            `update public.profiles set role = $2, status = $3, disabled_reason = $4, must_change_password = $5 where id = $1`,
            [eq('id'), body.role, body.status, body.disabled_reason, body.must_change_password],
          ),
        );
        return reply(204, undefined);
      }
      if (method === 'POST' && p === '/rest/v1/audit_log') {
        await asService(db, (d) =>
          d.query('insert into public.audit_log (event, target_id) values ($1, $2)', [body.event, body.target_id]),
        );
        return reply(201, undefined);
      }
      if (method === 'POST' && p === '/rest/v1/rpc/admin_revoke_sessions') {
        const [r] = await asService(db, (d) => rows(d, 'select public.admin_revoke_sessions($1) as n', [body.p_user_id]));
        return reply(200, r.n);
      }
      return reply(404, { message: 'not found' });
    } catch (err) {
      return reply(400, { message: /** @type {Error} */ (err).message });
    }
  };
  return { fetch: fakeFetch, calls };
}

/**
 * @param {import('@electric-sql/pglite').PGlite} db
 * @param {Partial<Parameters<typeof createAdmin>[0]>} [extra]
 */
async function run(db, extra = {}) {
  // O projeto aceita a legada de teste ou, quando o teste usa a secret de teste, só ela.
  const fake = fakeSupabase(db, extra.serviceKey === SECRET ? SECRET : KEY);
  /** @type {string[]} */
  const logs = [];
  let asked = 0;
  const result = await createAdmin({
    supabaseUrl: URL_,
    serviceKey: KEY,
    username: 'dono.admin',
    getPassword: async () => {
      asked++;
      return GOOD_PW;
    },
    fetch: fake.fetch,
    log: (m) => logs.push(m),
    ...extra,
  });
  return { result, logs, asked, calls: fake.calls };
}

describe('create-admin: fluxo contra o banco', () => {
  it('cria o admin ativo, com evento no audit, e nunca imprime senha/chave', async () => {
    const db = await createDb();
    const { result, logs, asked } = await run(db);
    assert.equal(result.action, 'created');
    assert.equal(asked, 1);
    const [p] = await rows(db, 'select username, role, status, must_change_password from public.profiles where id = $1', [
      result.userId,
    ]);
    assert.deepEqual(p, { username: 'dono.admin', role: 'admin', status: 'active', must_change_password: false });
    const [u] = await rows(db, 'select email from auth.users where id = $1', [result.userId]);
    assert.equal(u.email, 'dono.admin' + DOMAIN);
    const ev = await rows(db, 'select event from public.audit_log where target_id = $1 order by id', [result.userId]);
    assert.deepEqual(ev.map((e) => e.event), ['register', 'activate']);
    for (const l of logs) {
      assert.ok(!l.includes(GOOD_PW) && !l.includes(KEY));
    }
  });

  it('com a secret key nova (sb_secret_): só no apikey, sem Bearer, e funciona', async () => {
    const db = await createDb();
    const { result, logs } = await run(db, { serviceKey: SECRET });
    assert.equal(result.action, 'created');
    for (const l of logs) assert.ok(!l.includes(SECRET));
    // A mesma chave no Bearer seria recusada (o fake imita o gateway).
    await assert.rejects(createAdmin({
      supabaseUrl: URL_, serviceKey: KEY, username: 'outro.admin', getPassword: async () => GOOD_PW,
      fetch: fakeSupabase(db, SECRET).fetch, log: () => {},
    }));
  });

  it('é idempotente: rodar de novo não pede senha nem muda nada', async () => {
    const db = await createDb();
    const first = await run(db);
    const again = await run(db);
    assert.equal(again.result.action, 'unchanged');
    assert.equal(again.result.userId, first.result.userId);
    assert.equal(again.asked, 0);
    assert.deepEqual(again.calls, ['GET /rest/v1/profiles']);
    assert.equal((await rows(db, 'select count(*)::int n from auth.users'))[0].n, 1);
  });

  it('--reset-password troca a senha, derruba as sessões e registra o evento', async () => {
    const db = await createDb();
    const { result } = await run(db);
    await db.query('insert into auth.sessions (user_id) values ($1), ($1)', [result.userId]);
    const NEW_PW = 'Outra-Senha-Bem-Longa-7';
    const r = await run(db, { resetPassword: true, getPassword: async () => NEW_PW });
    assert.equal(r.result.action, 'password_reset');
    const [u] = await rows(db, 'select encrypted_password from auth.users where id = $1', [result.userId]);
    assert.equal(u.encrypted_password, 'fakehash:' + NEW_PW);
    assert.deepEqual(await rows(db, 'select 1 from auth.sessions where user_id = $1', [result.userId]), []);
    assert.ok(r.logs.some((l) => l.includes('2 sessão')));
    const ev = await rows(db, `select 1 from public.audit_log where event = 'password_change' and target_id = $1`, [
      result.userId,
    ]);
    assert.equal(ev.length, 1);
  });

  it('reativa um admin desativado (recuperação só pelo script)', async () => {
    const db = await createDb();
    const id = await createUser(db, 'dono.admin', { role: 'admin', status: 'disabled', disabledReason: 'admin' });
    const r = await run(db);
    assert.equal(r.result.action, 'updated');
    const [p] = await rows(db, 'select status, disabled_reason from public.profiles where id = $1', [id]);
    assert.deepEqual(p, { status: 'active', disabled_reason: null });
  });

  it('recusa promover usuário comum sem --promote-existing; promove com a flag', async () => {
    const db = await createDb();
    const id = await createUser(db, 'dono.admin', { status: 'active' });
    await assert.rejects(run(db), /já existe como usuário comum/);
    assert.equal((await rows(db, 'select role from public.profiles where id = $1', [id]))[0].role, 'user');
    const r = await run(db, { promoteExisting: true });
    assert.equal(r.result.action, 'updated');
    assert.equal((await rows(db, 'select role from public.profiles where id = $1', [id]))[0].role, 'admin');
  });

  it('senha fraca é recusada ANTES de criar qualquer coisa', async () => {
    const db = await createDb();
    await assert.rejects(run(db, { getPassword: async () => 'curta123' }), /pelo menos 14/);
    assert.equal((await rows(db, 'select count(*)::int n from auth.users'))[0].n, 0);
  });

  it('erro HTTP vira mensagem segura (sem ecoar a chave)', async () => {
    const db = await createDb();
    await assert.rejects(run(db, { serviceKey: 'chave-errada' }), (err) => {
      assert.ok(err instanceof AdminScriptError);
      assert.match(err.message, /HTTP 401/);
      assert.ok(!err.message.includes('chave-errada'));
      return true;
    });
  });
});

describe('create-admin: validações', () => {
  it('username segue a mesma regra do banco (e do GoTrue)', () => {
    assert.equal(validateUsername('  Dono.Admin '), 'dono.admin');
    for (const bad of ['ab', '.adm', 'adm.', 'a..b', 'com espaço', 'x'.repeat(31), undefined]) {
      assert.throws(() => validateUsername(bad), AdminScriptError, String(bad));
    }
  });

  it('senha do admin: ≥14, ≤72 bytes, sem espaço nas pontas, variada e sem o username', () => {
    validateAdminPassword(GOOD_PW, 'dono');
    assert.throws(() => validateAdminPassword('Abcdefghijk1!', 'dono'), /14/);
    assert.throws(() => validateAdminPassword('é'.repeat(37), 'dono'), /72 bytes/);
    assert.throws(() => validateAdminPassword(' Cavalo-Bateria-42', 'dono'), /espaço/);
    assert.throws(() => validateAdminPassword('aaaaaaaaaaaaaaaaaaaa', 'dono'), /repetitiva/);
    assert.throws(() => validateAdminPassword('Meu-dono-Admin-123', 'dono'), /username/);
  });

  it('SUPABASE_URL exige https (http só em localhost)', () => {
    assert.equal(validateSupabaseUrl('https://x.supabase.co/'), 'https://x.supabase.co');
    assert.equal(validateSupabaseUrl('http://127.0.0.1:54321'), 'http://127.0.0.1:54321');
    assert.throws(() => validateSupabaseUrl('http://x.supabase.co'), /https/);
    assert.throws(() => validateSupabaseUrl(''), /inválida/);
  });

  it('parseEnv entende comentários e aspas', () => {
    assert.deepEqual(parseEnv('# c\nA=1\nexport B="dois # não é comentário"\nC=tres # comentário\n\nruim'), {
      A: '1',
      B: 'dois # não é comentário',
      C: 'tres',
    });
  });

  it('loadConfig: ambiente sobrepõe .env; sem chave dá erro claro', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eqm-'));
    try {
      writeFileSync(join(dir, '.env'), 'SUPABASE_URL=https://a.supabase.co\nSUPABASE_SERVICE_ROLE_KEY=k1\n');
      assert.deepEqual(loadConfig({ cwd: dir, env: {} }), { supabaseUrl: 'https://a.supabase.co', serviceKey: 'k1' });
      assert.equal(loadConfig({ cwd: dir, env: { SUPABASE_SERVICE_ROLE_KEY: 'k2' } }).serviceKey, 'k2');
      assert.throws(() => loadConfig({ cwd: dir, envFile: 'nao-existe.env', env: { SUPABASE_URL: URL_ } }), /EQ_SERVICE_KEY \(ou SUPABASE_SERVICE_ROLE_KEY\)/);
      // EQ_SERVICE_KEY (no ambiente ou no arquivo) vence a SUPABASE_SERVICE_ROLE_KEY.
      assert.equal(loadConfig({ cwd: dir, env: { EQ_SERVICE_KEY: SECRET } }).serviceKey, SECRET);
      writeFileSync(join(dir, '.env'), `SUPABASE_URL=https://a.supabase.co\nEQ_SERVICE_KEY=${SECRET}\n`);
      assert.equal(loadConfig({ cwd: dir, env: { SUPABASE_SERVICE_ROLE_KEY: 'k2' } }).serviceKey, SECRET);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parseArgs', () => {
    assert.deepEqual(parseArgs(['--username', 'x', '--reset-password']), {
      username: 'x', resetPassword: true, promoteExisting: false, envFile: undefined, help: false,
    });
    assert.equal(parseArgs(['--env=.env.prod', '--username=y']).envFile, '.env.prod');
    assert.throws(() => parseArgs(['--username']), /Faltou/);
    assert.throws(() => parseArgs(['--senha', 'x']), /desconhecida/);
  });
});
