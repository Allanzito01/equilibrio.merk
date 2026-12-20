// @ts-check
// Camada HTTP, envelope do contrato, todos os códigos de erro, validação e cripto.
import './support/webcrypto.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { setupEdge, ENV, ORIGIN, STRONG, ADMIN_PW, HANDLERS } from './support/edge.mjs';
import { createFakeSupabase } from './support/fake-supabase.mjs';
import { createDb } from './support/db.mjs';
import { createServer, clientIp, MAX_BODY_BYTES } from '../functions/_shared/http.js';
import { ERRORS, ERROR_CODES } from '../functions/_shared/errors.js';
import { hashIp, generateTempPassword, decodeJwtPayload } from '../functions/_shared/crypto.js';
import {
  normalizeUsername, requireStrongPassword, isCommonPassword, cleanText, USERNAME_RE,
} from '../functions/_shared/validate.js';
import { COMMON_PASSWORDS_COUNT } from '../functions/_shared/common-passwords.js';
import { CURRENT_TERMS_VERSION } from '../functions/_shared/handlers/register.js';

const e = await setupEdge();
await e.seedUser('ok.user');
await e.seedUser('pend.user', { status: 'pending' });
await e.seedUser('off.user', { status: 'disabled' });
await e.seedUser('temp.user', { mustChange: true });
await e.seedUser('boss', { role: 'admin', password: ADMIN_PW });
const okToken = await e.tokenFor('ok.user');
// Parte 4: um link de outra conta para os códigos da função share.
const shareOwner = await e.seedUser('dono.link');
const shared = await e.newShare(shareOwner);
/** @param {string} ip */
const openShare = async (ip) => {
  const r = await e.call('share', { action: 'open', code: shared.code, accept18: true, acceptTerms: true }, { ip, token: null });
  if (!r.json.ok) throw new Error(JSON.stringify(r.json));
  return /** @type {string} */ (r.json.data.sessionToken);
};
const tempToken = await e.tokenFor('temp.user');

describe('contrato: cada código de erro tem um cenário real', () => {
  /** @type {Record<string, () => Promise<{ status: number, json: any }>>} */
  const scenarios = {
    invalid_input: () => e.call('register', { username: 'x' }),
    invalid_credentials: () => e.call('login', { username: 'ok.user', password: 'errada-123456' }, { ip: '10.9.0.1' }),
    locked: async () => {
      for (let i = 0; i < 4; i++) await e.call('login', { username: 'alvo.lock', password: `e-${i}-123456` }, { ip: '10.9.0.2' });
      return e.call('login', { username: 'alvo.lock', password: 'e-5-123456' }, { ip: '10.9.0.2' });
    },
    pending_approval: () => e.call('login', { username: 'pend.user', password: STRONG }, { ip: '10.9.0.3' }),
    account_disabled: () => e.call('login', { username: 'off.user', password: STRONG }, { ip: '10.9.0.4' }),
    rate_limited: async () => {
      for (let i = 0; i < 5; i++) await e.call('contact', { message: `m${i}`, website: '' }, { ip: '10.9.0.5' });
      return e.call('contact', { message: 'm', website: '' }, { ip: '10.9.0.5' });
    },
    forbidden: () => e.call('admin', { action: 'list_users' }, { token: okToken }),
    weak_password: () => e.call('register', {
      username: 'novo.fraco', password: 'senhasenha', confirmAge: true, confirmResponsibility: true,
      acceptTerms: true, termsVersion: CURRENT_TERMS_VERSION, website: '',
    }),
    username_taken: () => e.call('register', {
      username: 'ok.user', password: STRONG, confirmAge: true, confirmResponsibility: true,
      acceptTerms: true, termsVersion: CURRENT_TERMS_VERSION, website: '',
    }, { ip: '10.9.0.6' }),
    must_change_password: () => e.call('account', { action: 'export' }, { token: tempToken }),
    // Parte 4 (função share).
    not_found: async () => {
      const sessionToken = await openShare('10.9.0.7');
      return e.call('share', { action: 'ops', sessionToken, ops: [{ op: 'item.delete', id: '00000000-0000-4000-8000-000000000000' }] }, { token: null });
    },
    limit_reached: async () => {
      const sessionToken = await openShare('10.9.0.8');
      await e.db.query(
        `insert into public.list_items (id, owner_id, list_id, name, quantity, unit)
         select gen_random_uuid(), $1, $2, 'Item ' || g, 1, 'un' from generate_series(1, 299) g`,
        [shareOwner, shared.listId],
      );
      return e.call('share', { action: 'ops', sessionToken, ops: [{ op: 'item.create', id: '00000000-0000-4000-8000-000000000001', listId: shared.listId, name: 'Mais um', quantity: 1, unit: 'un' }] }, { token: null });
    },
    share_expired: () => e.call('share', { action: 'read', sessionToken: 'x'.repeat(43) }, { token: null }),
    share_full: async () => {
      // Enche as 5 vagas (as que outros cenários já ocuparam respondem share_full aqui).
      for (let i = 0; i < 5; i++) {
        await e.call('share', { action: 'open', code: shared.code, accept18: true, acceptTerms: true }, { ip: `10.9.0.${10 + i}`, token: null });
      }
      return e.call('share', { action: 'open', code: shared.code, accept18: true, acceptTerms: true }, { ip: '10.9.0.20', token: null });
    },
    internal: async () => {
      e.fake.state.gotrueRateLimited = false;
      const db = await createDb();
      const broken = createFakeSupabase(db);
      const server = createServer(HANDLERS.login, {
        env: ENV,
        fetch: async (input, init) => (String(input).includes('/rpc/login_lock_status') ? new Response('boom', { status: 503 }) : broken.fetch(input, init)),
        sleep: async () => {},
        log: () => {},
      });
      const res = await server(new Request('https://x/functions/v1/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'a.b', password: 'x' }),
      }));
      return { status: res.status, json: await res.json() };
    },
  };

  it('a tabela cobre os 15 códigos do contrato (11 da Parte 1 + 4 da função share)', () => {
    assert.deepEqual(Object.keys(scenarios).sort(), [...ERROR_CODES].sort());
    assert.equal(ERROR_CODES.length, 15);
  });

  for (const [code, run] of Object.entries(scenarios)) {
    it(`${code}: envelope { ok:false, error:{ code, message } } e status HTTP coerente`, async () => {
      const r = await run();
      assert.equal(r.json.ok, false);
      assert.equal(r.json.error.code, code);
      assert.equal(typeof r.json.error.message, 'string');
      assert.ok(r.json.error.message.length > 5);
      assert.equal(r.status, ERRORS[/** @type {keyof typeof ERRORS} */ (code)].status);
      assert.deepEqual(Object.keys(r.json).sort(), ['error', 'ok']);
    });
  }
});

describe('camada HTTP', () => {
  it('só POST JSON', async () => {
    const get = await e.call('login', null, { method: 'GET' });
    assert.equal(get.json.error.code, 'invalid_input');
    const form = await e.call('login', null, { contentType: 'text/plain', raw: 'username=a' });
    assert.equal(form.json.error.code, 'invalid_input');
    const broken = await e.call('login', null, { raw: '{"username":' });
    assert.equal(broken.json.error.code, 'invalid_input');
  });

  it(`corpo acima de ${MAX_BODY_BYTES} bytes é recusado`, async () => {
    const r = await e.call('contact', { message: 'x'.repeat(MAX_BODY_BYTES), website: '' });
    assert.equal(r.json.error.code, 'invalid_input');
    assert.match(r.json.error.message, /grandes/);
  });

  it('CORS: preflight só para origem permitida; origem estranha é recusada no servidor', async () => {
    const pre = await e.call('login', null, { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
    const evilPre = await e.call('login', null, { method: 'OPTIONS', origin: 'https://evil.example' });
    assert.equal(evilPre.status, 403);
    assert.equal(evilPre.headers.get('access-control-allow-origin'), null);
    const evil = await e.call('login', { username: 'ok.user', password: STRONG }, { origin: 'https://evil.example' });
    assert.equal(evil.json.error.code, 'forbidden');
    const noOrigin = await e.call('login', { username: 'ok.user', password: STRONG }, { origin: null, ip: '10.9.1.1' });
    assert.equal(noOrigin.json.ok, true, 'sem Origin (app nativo/curl) segue o fluxo normal');
  });

  it('configuração ausente (sem sal, sal curto, sem URL) => internal, e avisa no log', async () => {
    for (const env of [{ ...ENV, IP_HASH_SALT: undefined }, { ...ENV, IP_HASH_SALT: 'curto' }, { ...ENV, SUPABASE_URL: undefined }]) {
      /** @type {string[]} */
      const logs = [];
      const server = createServer(HANDLERS.login, { env, log: (m) => logs.push(m) });
      const res = await server(new Request('https://x/functions/v1/login', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      }));
      assert.equal((await res.json()).error.code, 'internal');
      assert.ok(logs[0].includes('IP_HASH_SALT'));
    }
  });

  it('erro inesperado não vaza detalhe interno para o cliente', async () => {
    const server = createServer(async () => {
      throw new Error('relation "segredo" does not exist at 10.0.0.5');
    }, { env: ENV, log: () => {} });
    const res = await server(new Request('https://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    const text = await res.text();
    assert.equal(res.status, 500);
    assert.ok(!text.includes('segredo') && !text.includes('10.0.0.5'));
  });

  it('IP do cliente: salto confiável (detalhes em edge-qa-fixes, QA-03)', () => {
    const req = (/** @type {Record<string,string>} */ h) => new Request('https://x', { headers: h });
    assert.equal(clientIp(req({ 'x-forwarded-for': '10.0.0.1, 203.0.113.9' })), '203.0.113.9');
    assert.equal(clientIp(req({ 'cf-connecting-ip': '2001:db8::1' })), '2001:db8::1');
    assert.equal(clientIp(req({})), 'unknown');
    assert.equal(clientIp(req({ 'x-forwarded-for': 'a'.repeat(500) })), 'unknown');
  });
});

describe('validação e cripto', () => {
  it('username: mesma regra do banco', () => {
    assert.equal(normalizeUsername('  Maria.Silva_01 '), 'maria.silva_01');
    for (const bad of ['ab', '.a.b', 'a.', 'a..b', 'com espaço', 'ação', 'x'.repeat(31), 42, null]) {
      assert.equal(normalizeUsername(bad), null, String(bad));
    }
    assert.equal(USERNAME_RE.source, '^[a-z0-9_-]+(\\.[a-z0-9_-]+)*$');
  });

  it('senha: regras e lista offline de senhas comuns', () => {
    assert.ok(COMMON_PASSWORDS_COUNT > 2000);
    for (const p of ['1234567890', 'qwertyuiop', 'Senha12345', 'FLAMENGO123', 'equilibrio.merk']) assert.ok(isCommonPassword(p), p);
    assert.equal(requireStrongPassword(STRONG, { username: 'ana' }), STRONG);
    assert.throws(() => requireStrongPassword('Curta-1', {}), { code: 'weak_password' });
    assert.throws(() => requireStrongPassword(STRONG.slice(0, 13), { min: 14 }), { code: 'weak_password' });
    assert.throws(() => requireStrongPassword(undefined), { code: 'invalid_input' });
  });

  it('cleanText remove controles e caracteres de inversão de texto', () => {
    assert.equal(cleanText(' a\u0000b\u202ec\r\nd\u200b '), 'abc\nd');
  });

  it('hashIp: HMAC-SHA-256 hex, depende do sal, determinístico', async () => {
    const a = await hashIp('203.0.113.9', 's'.repeat(32));
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.equal(a, await hashIp('203.0.113.9', 's'.repeat(32)));
    assert.notEqual(a, await hashIp('203.0.113.9', 't'.repeat(32)));
    assert.notEqual(a, await hashIp('203.0.113.8', 's'.repeat(32)));
  });

  it('senha provisória: 16 caracteres sem ambíguos, aleatória e sem viés de módulo', () => {
    const seen = new Set();
    for (let i = 0; i < 200; i++) {
      const p = generateTempPassword();
      assert.match(p, /^[a-km-zA-HJ-NP-Z2-9]{4}(-[a-km-zA-HJ-NP-Z2-9]{4}){3}$/);
      seen.add(p);
    }
    assert.equal(seen.size, 200);
    // bytes ≥ 224 (fora do múltiplo de 56) são descartados
    let calls = 0;
    const p = generateTempPassword((arr) => {
      calls++;
      arr.fill(calls === 1 ? 250 : 0);
      return arr;
    });
    assert.equal(p, 'aaaa-aaaa-aaaa-aaaa');
    assert.equal(calls, 2);
  });

  it('decodeJwtPayload tolera lixo', () => {
    assert.equal(decodeJwtPayload('lixo'), null);
    assert.equal(decodeJwtPayload('a.###.c'), null);
    assert.deepEqual(decodeJwtPayload(`x.${Buffer.from('{"sub":"1"}').toString('base64url')}.y`), { sub: '1' });
  });
});
