// @ts-check
// Edge Function register.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { rows } from './support/db.mjs';
import { setupEdge, STRONG } from './support/edge.mjs';
import { CURRENT_TERMS_VERSION, PENDING_CAP, REGISTER_IP_LIMIT } from '../functions/_shared/handlers/register.js';

const e = await setupEdge();
/** @param {Record<string, unknown>} [over] */
const body = (over = {}) => ({
  username: 'carla.dias',
  password: STRONG,
  confirmAge: true,
  confirmResponsibility: true,
  acceptTerms: true,
  termsVersion: CURRENT_TERMS_VERSION,
  website: '',
  ...over,
});
let ipSeq = 0;
const ip = () => `198.18.0.${++ipSeq}`;

describe('register', () => {
  it('cria conta PENDING com aceite registrado e só responde { status: "pending" }', async () => {
    const r = await e.call('register', body(), { ip: ip() });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, data: { status: 'pending' } });
    const [p] = await rows(e.db, `select * from public.profiles where username = 'carla.dias'`);
    assert.equal(p.status, 'pending');
    assert.equal(p.role, 'user');
    assert.equal(p.terms_version, CURRENT_TERMS_VERSION);
    assert.ok(p.terms_accepted_at && p.age_confirmed_at && p.responsibility_confirmed_at);
    const [ev] = await rows(e.db, `select actor_id, target_id from public.audit_log where event = 'register'`);
    assert.equal(ev.target_id, p.id);
  });

  it('a conta nova não consegue entrar até ser aprovada', async () => {
    const r = await e.call('login', { username: 'carla.dias', password: STRONG }, { ip: ip() });
    assert.equal(r.json.error.code, 'pending_approval');
  });

  it('username repetido (sem diferenciar maiúsculas) => username_taken', async () => {
    const r = await e.call('register', body({ username: 'Carla.Dias' }), { ip: ip() });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'username_taken');
  });

  it('honeypot preenchido: finge sucesso e não cria nada', async () => {
    const r = await e.call('register', body({ username: 'robo.spam', website: 'http://spam' }), { ip: ip() });
    assert.deepEqual(r.json, { ok: true, data: { status: 'pending' } });
    assert.deepEqual(await rows(e.db, `select 1 from public.profiles where username = 'robo.spam'`), []);
  });

  /** @type {[string, Record<string, unknown>][]} */
  const invalid = [
    ['sem 18+', { confirmAge: false }],
    ['sem declaração', { confirmResponsibility: undefined }],
    ['sem aceite', { acceptTerms: 'true' }],
    ['versão dos termos antiga', { termsVersion: '0.9' }],
    ['username inválido', { username: 'a..b' }],
    ['username curto', { username: 'ab' }],
  ];
  for (const [name, over] of invalid) {
    it(`${name} => invalid_input`, async () => {
      const r = await e.call('register', body({ username: 'valido.novo', ...over }), { ip: ip() });
      assert.equal(r.json.error.code, 'invalid_input');
      assert.deepEqual(await rows(e.db, `select 1 from public.profiles where username = 'valido.novo'`), []);
    });
  }

  for (const [name, pw] of [
    ['curta', 'Ab3$efgh!'],
    ['comum', 'Senha12345'],
    ['comum (lista SecLists)', 'qwertyuiop123'],
    ['repetitiva', 'aaaaaaaaaaaa'],
    ['sequência', '0123456789'],
    ['contém o username', 'xx-valido.novo-xx'],
    ['> 72 bytes', 'é'.repeat(40)],
  ]) {
    it(`senha ${name} => weak_password`, async () => {
      const r = await e.call('register', body({ username: 'valido.novo', password: pw }), { ip: ip() });
      assert.equal(r.json.error.code, 'weak_password', pw);
    });
  }

  it(`limite por IP: ${REGISTER_IP_LIMIT.max} cadastros/hora`, async () => {
    const sameIp = '198.18.9.9';
    for (let i = 0; i < REGISTER_IP_LIMIT.max; i++) {
      const r = await e.call('register', body({ username: `lote.ip${i}` }), { ip: sameIp });
      assert.equal(r.json.ok, true, `cadastro ${i}`);
    }
    const r = await e.call('register', body({ username: 'lote.ip.extra' }), { ip: sameIp });
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'rate_limited');
  });

  it(`teto de ${PENDING_CAP} cadastros pendentes`, async () => {
    const [{ n }] = await rows(e.db, `select count(*)::int n from public.profiles where status = 'pending'`);
    for (let i = n; i < PENDING_CAP; i++) await e.seedUser(`fila${i}`, { status: 'pending' });
    const r = await e.call('register', body({ username: 'passou.do.teto' }), { ip: ip() });
    assert.equal(r.json.error.code, 'rate_limited');
    assert.match(r.json.error.message, /aguardando aprovação/);
  });

  it('se gravar o aceite falhar, o usuário criado é apagado (nada fica pela metade)', async () => {
    const e2 = await setupEdge();
    e2.fake.state.failProfilePatch = true;
    const r = await e2.call('register', body({ username: 'meio.caminho' }));
    assert.equal(r.json.error.code, 'internal');
    assert.equal(r.json.error.message, 'Algo deu errado. Tente de novo em instantes.');
    assert.deepEqual(await rows(e2.db, `select 1 from auth.users where email like 'meio.caminho@%'`), []);
    assert.ok(e2.logs.some((l) => l.startsWith('erro interno:')));
    assert.ok(!e2.logs.join('\n').includes(STRONG), 'senha nunca vai para o log');
  });

  it('a versão dos Termos no código bate com docs/legal (termos e política)', () => {
    for (const f of ['termos-uso.md', 'politica-privacidade.md']) {
      const text = readFileSync(new URL(`../../docs/legal/${f}`, import.meta.url), 'utf8');
      const m = /\*\*Versão:\*\*\s*([0-9.]+)/.exec(text);
      assert.equal(m?.[1], CURRENT_TERMS_VERSION, f);
    }
  });
});
