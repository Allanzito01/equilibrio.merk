// @ts-check
// Chaves de API do servidor: EQ_SERVICE_KEY/EQ_ANON_KEY (chaves novas sb_secret_ e
// sb_publishable_) com fallback para SUPABASE_SERVICE_ROLE_KEY/SUPABASE_ANON_KEY
// (JWT legadas), e os headers certos para cada uma (functions/_shared/keys.js).
// Regra do Supabase: chave nova só no `apikey`, nunca no `Authorization: Bearer`.
import './support/webcrypto.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOpaqueKey, keyHeaders, resolveKeys } from '../functions/_shared/keys.js';
import { createBackend, BackendError } from '../functions/_shared/backend.js';
import { createServer } from '../functions/_shared/http.js';
import { login } from '../functions/_shared/handlers/login.js';
import { CURRENT_TERMS_VERSION } from '../functions/_shared/handlers/register.js';
import { setupEdge, LEGACY_ENV, NEW_KEYS_ENV, ORIGIN, STRONG, ADMIN_PW } from './support/edge.mjs';
import { SERVICE_KEY, ANON_KEY as LEGACY_ANON, SECRET_KEY, PUBLISHABLE_KEY, SUPABASE_URL, fakeJwt } from './support/fake-supabase.mjs';

const NEW_PW = 'Outra-Senha-Bem-Forte-91';

describe('keys.js: de onde vem a chave e como ela vai no HTTP', () => {
  it('EQ_SERVICE_KEY/EQ_ANON_KEY têm preferência; SUPABASE_* é o fallback; vazio não conta', () => {
    assert.deepEqual(resolveKeys({ EQ_SERVICE_KEY: 'sb_secret_x', SUPABASE_SERVICE_ROLE_KEY: 'legada', EQ_ANON_KEY: 'sb_publishable_y', SUPABASE_ANON_KEY: 'anon' }),
      { serviceKey: 'sb_secret_x', serviceFrom: 'EQ_SERVICE_KEY', anonKey: 'sb_publishable_y', anonFrom: 'EQ_ANON_KEY' });
    assert.deepEqual(resolveKeys({ SUPABASE_SERVICE_ROLE_KEY: 'legada', SUPABASE_ANON_KEY: 'anon' }),
      { serviceKey: 'legada', serviceFrom: 'SUPABASE_SERVICE_ROLE_KEY', anonKey: 'anon', anonFrom: 'SUPABASE_ANON_KEY' });
    assert.deepEqual(resolveKeys({ EQ_SERVICE_KEY: '  ', SUPABASE_SERVICE_ROLE_KEY: 'legada', EQ_ANON_KEY: '' }),
      { serviceKey: 'legada', serviceFrom: 'SUPABASE_SERVICE_ROLE_KEY', anonKey: undefined, anonFrom: null });
    assert.deepEqual(resolveKeys({}), { serviceKey: undefined, serviceFrom: null, anonKey: undefined, anonFrom: null });
  });

  it('chave nova => só apikey; JWT legada => apikey + Bearer; nada é decodificado', () => {
    assert.deepEqual(keyHeaders(SECRET_KEY), { apikey: SECRET_KEY });
    assert.deepEqual(keyHeaders(PUBLISHABLE_KEY), { apikey: PUBLISHABLE_KEY });
    assert.deepEqual(keyHeaders('sb_secret_com.pontos.de.jwt'), { apikey: 'sb_secret_com.pontos.de.jwt' });
    assert.deepEqual(keyHeaders(SERVICE_KEY), { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` });
    assert.deepEqual(keyHeaders(LEGACY_ANON), { apikey: LEGACY_ANON, Authorization: `Bearer ${LEGACY_ANON}` });
    // Lixo que não é JWT nem chave nova: segue como legada, sem lançar erro.
    assert.deepEqual(keyHeaders('%%%.@@@'), { apikey: '%%%.@@@', Authorization: 'Bearer %%%.@@@' });
    assert.equal(isOpaqueKey('SB_SECRET_x'), false, 'o prefixo é exato');
    assert.equal(isOpaqueKey('xsb_secret_'), false);
  });
});

describe('configuração', () => {
  /** @param {Record<string, string|undefined>} env */
  async function loginWith(env) {
    /** @type {string[]} */
    const logs = [];
    const server = createServer(login, { env, fetch: async () => new Response('{}', { status: 500 }), log: (m) => logs.push(m), sleep: async () => {}, jitterMs: () => 0 });
    const res = await server(new Request(`${SUPABASE_URL}/functions/v1/login`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: ORIGIN }, body: JSON.stringify({ username: 'ana', password: STRONG }),
    }));
    return { status: res.status, json: await res.json(), logs };
  }

  it('sem EQ_SERVICE_KEY e sem SUPABASE_SERVICE_ROLE_KEY: internal, e o log cita os nomes novos', async () => {
    const { EQ_SERVICE_KEY: _a, SUPABASE_SERVICE_ROLE_KEY: _b, ...env } = NEW_KEYS_ENV;
    const r = await loginWith(env);
    assert.deepEqual([r.status, r.json.error.code], [500, 'internal']);
    assert.equal(r.logs.length, 1);
    assert.match(r.logs[0], /EQ_SERVICE_KEY \(ou SUPABASE_SERVICE_ROLE_KEY\)/);
  });

  it('só EQ_SERVICE_KEY (sem nenhuma SUPABASE_*_KEY) já basta', async () => {
    const { SUPABASE_SERVICE_ROLE_KEY: _b, SUPABASE_ANON_KEY: _c, ...env } = NEW_KEYS_ENV;
    const r = await loginWith(env);
    // Passou da configuração: o erro agora é o do backend falso (500 no GoTrue).
    assert.deepEqual(r.logs.filter((m) => m.includes('configuração')), []);
  });
});

/**
 * Fluxo real das funções contra o projeto falso, e a credencial de cada pedido.
 * @param {'legacy'|'new'} keys
 */
async function runFlows(keys) {
  const e = await setupEdge({ keys, env: { CAPTCHA_ENABLED: 'true', CAPTCHA_SECRET: 'segredo-de-teste' } });
  e.fake.state.captchaRequired = true;
  await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
  // Cadastro (anônimo) => aprovação pelo admin (service_role no GoTrue admin e no PostgREST).
  const reg = await e.call('register', { username: 'nova.conta', password: STRONG, confirmAge: true, confirmResponsibility: true, acceptTerms: true, termsVersion: CURRENT_TERMS_VERSION, website: '', captchaToken: 'ok-1' });
  assert.equal(reg.json.ok, true, JSON.stringify(reg.json));
  const adminTok = (await e.call('login', { username: 'chefe', password: ADMIN_PW, captchaToken: 'ok-2' })).json.data.session.access_token;
  const users = (await e.call('admin', { action: 'list_users' }, { token: adminTok })).json.data;
  const id = users.find((/** @type {any} */ u) => u.username === 'nova.conta').id;
  assert.equal((await e.call('admin', { action: 'activate', userId: id }, { token: adminTok })).json.ok, true);
  // Login, export, troca de senha (confirmação da senha com a credencial de serviço).
  const tok = (await e.call('login', { username: 'nova.conta', password: STRONG, captchaToken: 'ok-3' })).json.data.session.access_token;
  assert.equal((await e.call('account', { action: 'export' }, { token: tok })).json.ok, true);
  const ch = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: NEW_PW }, { token: tok });
  assert.equal(ch.json.ok, true, JSON.stringify(ch.json));
  // O link compartilhado (rpc) e a senha provisória pelo admin (PUT no GoTrue admin).
  const s = await e.newShare(id);
  const open = await e.call('share', { action: 'open', code: s.code, accept18: true, acceptTerms: true }, { token: null });
  assert.equal(open.json.ok, true, JSON.stringify(open.json));
  assert.equal((await e.call('admin', { action: 'temp_password', userId: id }, { token: adminTok })).json.ok, true);
  return e;
}

/** @param {string|undefined} a */
const isUserJwt = (a) => typeof a === 'string' && /^Bearer [\w-]+\.[\w-]+\.fakesig$/.test(a) && !a.includes(SERVICE_KEY) && !a.includes(LEGACY_ANON);

describe('headers no fio com as chaves novas (legadas desligadas no projeto)', () => {
  it('serviço: só apikey sb_secret_; login: só apikey sb_publishable_; /auth/v1/user: publishable + JWT do usuário', async () => {
    const e = await runFlows('new');
    const reqs = e.fake.state.requests;
    assert.ok(reqs.length > 20, String(reqs.length));
    for (const r of reqs) {
      const where = `${r.method} ${r.path}`;
      assert.ok(r.apikey === SECRET_KEY || r.apikey === PUBLISHABLE_KEY, `${where}: apikey ${r.apikey}`);
      assert.ok(!String(r.authorization ?? '').includes('sb_'), `${where}: chave nova no Bearer`);
      if (r.path.startsWith('/rest/v1/') || r.path.startsWith('/auth/v1/admin/')) {
        assert.deepEqual([r.apikey, r.authorization], [SECRET_KEY, undefined], where);
      } else if (r.path === '/auth/v1/user') {
        assert.equal(r.apikey, PUBLISHABLE_KEY, where);
        assert.ok(isUserJwt(r.authorization), `${where}: ${r.authorization}`);
      } else if (r.path === '/auth/v1/token') {
        assert.ok(r.authorization === undefined, `${where}: ${r.authorization}`);
        assert.ok(r.apikey === PUBLISHABLE_KEY || r.apikey === SECRET_KEY, where);
      } else {
        assert.fail(`pedido inesperado: ${where}`);
      }
    }
    // Os dois usos do /auth/v1/token: login (pública) e confirmação de senha (serviço).
    const grants = e.fake.state.grants.map((g) => g.role);
    assert.ok(grants.includes('anon') && grants.includes('service_role'), grants.join(','));
    for (const p of ['/rest/v1/rpc/', '/auth/v1/admin/users', '/auth/v1/user', '/auth/v1/token']) {
      assert.ok(reqs.some((r) => r.path.startsWith(p)), `cobriu ${p}`);
    }
  });

  it('o front sem sessão manda a publishable como Bearer: vira visitante sem ir ao GoTrue', async () => {
    const e = await setupEdge({ keys: 'new' });
    e.fake.state.requests.length = 0;
    const r = await e.call('account', { action: 'export' }, { token: PUBLISHABLE_KEY });
    assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden']);
    assert.deepEqual(e.fake.state.requests.filter((x) => x.path === '/auth/v1/user'), []);
  });

  it('o projeto falso recusa as chaves legadas nesse modo (prova de que EQ_* é que vale)', async () => {
    const e = await setupEdge({ keys: 'new' });
    const legacy = createBackend({ url: SUPABASE_URL, serviceKey: SERVICE_KEY, anonKey: LEGACY_ANON, fetch: e.fake.fetch });
    await assert.rejects(legacy.profileById('00000000-0000-4000-8000-000000000000'), BackendError);
    const modern = createBackend({ url: SUPABASE_URL, serviceKey: SECRET_KEY, anonKey: PUBLISHABLE_KEY, fetch: e.fake.fetch });
    assert.equal(await modern.profileById('00000000-0000-4000-8000-000000000000'), null);
    // E uma chave nova no Bearer é recusada, como no gateway.
    const res = await e.fake.fetch(`${SUPABASE_URL}/rest/v1/profiles?select=id`, { headers: { apikey: SECRET_KEY, Authorization: `Bearer ${SECRET_KEY}` } });
    assert.equal(res.status, 401);
  });
});

describe('headers no fio com o fallback legado (SUPABASE_*)', () => {
  it('serviço: apikey + Bearer da JWT legada; login: a anon legada; /auth/v1/user: anon + JWT do usuário', async () => {
    const e = await runFlows('legacy');
    for (const r of e.fake.state.requests) {
      const where = `${r.method} ${r.path}`;
      if (r.path.startsWith('/rest/v1/') || r.path.startsWith('/auth/v1/admin/')) {
        assert.deepEqual([r.apikey, r.authorization], [SERVICE_KEY, `Bearer ${SERVICE_KEY}`], where);
      } else if (r.path === '/auth/v1/user') {
        assert.equal(r.apikey, LEGACY_ANON, where);
        assert.ok(isUserJwt(r.authorization), where);
      } else {
        assert.equal(r.path, '/auth/v1/token', where);
        assert.ok(r.apikey === LEGACY_ANON || r.apikey === SERVICE_KEY, where);
        assert.equal(r.authorization, `Bearer ${r.apikey}`, where);
      }
    }
    assert.equal(LEGACY_ENV.SUPABASE_SERVICE_ROLE_KEY, SERVICE_KEY);
  });
});

describe('configuração mista (publishable nova + service legada)', () => {
  it('o login leva só a chave pública: o Bearer da service_role nunca vaza', async () => {
    /** @type {{ path: string, headers: Record<string, string> }[]} */
    const seen = [];
    const backend = createBackend({
      url: SUPABASE_URL, serviceKey: SERVICE_KEY, anonKey: PUBLISHABLE_KEY,
      fetch: async (input, init) => {
        seen.push({ path: new URL(String(input)).pathname, headers: /** @type {any} */ (init?.headers) });
        return new Response(JSON.stringify({ code: 401 }), { status: 401 });
      },
    });
    await backend.passwordGrant('a@b.c', 'x');
    await backend.getUser(fakeJwt({ role: 'authenticated', sub: 'u' }));
    await backend.passwordGrant('a@b.c', 'x', { adminBearer: true });
    const [grant, user, admin] = seen;
    assert.deepEqual([grant.headers.apikey, grant.headers.Authorization], [PUBLISHABLE_KEY, undefined]);
    assert.equal(user.headers.apikey, PUBLISHABLE_KEY);
    assert.ok(!user.headers.Authorization.includes(SERVICE_KEY));
    assert.deepEqual([admin.headers.apikey, admin.headers.Authorization], [SERVICE_KEY, `Bearer ${SERVICE_KEY}`]);
  });
});
