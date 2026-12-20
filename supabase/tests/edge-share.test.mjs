// @ts-check
// Parte 4 · Edge Function share (lado de quem recebe o link): open/read/ops/leave
// pela camada HTTP real (CORS, envelope, limites por IP em hash), contra o PGlite.
// O comprador nunca recebe JWT; o código e o token nunca chegam ao banco em claro.
import './support/webcrypto.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rows, as } from './support/db.mjs';
import { setupEdge, ENV, ORIGIN, STRONG, ADMIN_PW } from './support/edge.mjs';
import { createServer, MAX_BODY_BYTES } from '../functions/_shared/http.js';
import { share, SHARE_MAX_BODY_BYTES, SHARE_OPEN_IP_LIMIT } from '../functions/_shared/handlers/share.js';
import { SUPABASE_URL } from './support/fake-supabase.mjs';

const e = await setupEdge();
const owner = await e.seedUser('dona.link');

/** @param {unknown} body @param {{ ip?: string, origin?: string|null }} [o] */
const call = (body, o = {}) => e.call('share', body, { token: null, ip: o.ip ?? '198.51.100.1', origin: o.origin });
/** @param {string} code @param {string} [ip] @param {Record<string, unknown>} [extra] */
const open = (code, ip = '198.51.100.1', extra = {}) => call({ action: 'open', code, accept18: true, acceptTerms: true, ...extra }, { ip });
const resetLimits = () => e.db.query(`delete from public.rate_limits where bucket like 'share\\_%'`);
const EXPIRED_BODY = { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.' } };

describe('função share: fluxo completo', () => {
  it('abrir (sem conta, sem JWT), ler, alterar e sair', async () => {
    const s = await e.newShare(owner);
    const o = await open(s.code, '198.51.100.2', { nickname: '  Ana  ' });
    assert.equal(o.status, 200);
    assert.equal(o.json.ok, true, JSON.stringify(o.json));
    assert.deepEqual(Object.keys(o.json.data).sort(), ['expiresAt', 'sessionToken']);
    const { sessionToken } = o.json.data;
    assert.match(sessionToken, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(sessionToken.split('.').length, 1, 'não é JWT');
    assert.ok(new Date(o.json.data.expiresAt).getTime() > Date.now() + 6 * 86400e3);

    const r = await call({ action: 'read', sessionToken });
    assert.equal(r.json.ok, true);
    assert.deepEqual(Object.keys(r.json.data).sort(), ['expiresAt', 'items', 'list', 'sections']);
    assert.deepEqual(r.json.data.list, { id: s.listId, name: 'Compras da semana', limitCents: 20000, marketName: null });
    assert.deepEqual(r.json.data.items.map((/** @type {any} */ i) => i.name), ['Arroz']);

    const added = randomUUID();
    const w = await call({ action: 'ops', sessionToken, ops: [
      { op: 'item.update', id: s.itemId, checked: true, priceCents: 1999 },
      { op: 'item.create', id: added, listId: s.listId, name: 'Leite', quantity: 6, unit: 'un' },
    ] });
    assert.deepEqual(w.json, { ok: true, data: { applied: 2 } });
    const [rice] = await rows(e.db, 'select checked, price_cents, shopper_nickname, shopper_marked from public.list_items where id = $1', [s.itemId]);
    assert.deepEqual(rice, { checked: true, price_cents: 1999, shopper_nickname: 'Ana', shopper_marked: true });

    assert.deepEqual((await call({ action: 'leave', sessionToken })).json, { ok: true, data: null });
    const after = await call({ action: 'read', sessionToken });
    assert.equal(after.status, 410);
    assert.deepEqual(after.json, EXPIRED_BODY);
  });

  it('erro de op: envelope {ok:false, error:{code, message, opIndex}} e nada é gravado', async () => {
    const s = await e.newShare(owner);
    const { sessionToken } = (await open(s.code, '198.51.100.3')).json.data;
    const r = await call({ action: 'ops', sessionToken, ops: [
      { op: 'item.update', id: s.itemId, checked: true },
      { op: 'list.update', id: s.listId, name: 'Hackeada' },
    ] });
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { ok: false, error: { code: 'forbidden', message: 'Pelo link só dá para incluir itens, alterar itens e mandar itens para a lixeira.', opIndex: 1 } });
    const [rice] = await rows(e.db, 'select checked from public.list_items where id = $1', [s.itemId]);
    assert.equal(rice.checked, false);
    const nf = await call({ action: 'ops', sessionToken, ops: [{ op: 'item.delete', id: randomUUID() }] });
    assert.deepEqual([nf.status, nf.json.error.code, nf.json.error.opIndex], [404, 'not_found', 0]);
    const notArray = await call({ action: 'ops', sessionToken, ops: { op: 'item.delete' } });
    assert.deepEqual([notArray.status, notArray.json.error.code, notArray.json.error.opIndex], [400, 'invalid_input', null]);
  });

  it('lote grande: aceita corpo acima dos 16 KiB das outras funções (até 128 KiB)', async () => {
    const s = await e.newShare(owner);
    const { sessionToken } = (await open(s.code, '198.51.100.4')).json.data;
    const big = Array.from({ length: 200 }, (_, i) => ({ op: 'item.update', id: s.itemId, checked: i % 2 === 0, name: `Arroz tipo 1 pacote de cinco quilos número ${i}` }));
    assert.ok(JSON.stringify(big).length > MAX_BODY_BYTES);
    assert.deepEqual((await call({ action: 'ops', sessionToken, ops: big })).json, { ok: true, data: { applied: 200 } });
    const huge = await e.call('share', { action: 'ops', sessionToken, ops: [], pad: 'x'.repeat(SHARE_MAX_BODY_BYTES) }, { token: null });
    assert.deepEqual([huge.status, huge.json.error.code], [400, 'invalid_input']);
  });

  it('CORS e método: origem permitida passa; origem estranha é recusada', async () => {
    const pre = await e.call('share', null, { method: 'OPTIONS', token: null });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(pre.headers.get('referrer-policy'), 'no-referrer');
    const evil = await call({ action: 'read', sessionToken: 'x'.repeat(43) }, { origin: 'https://evil.example' });
    assert.equal(evil.json.error.code, 'forbidden');
    assert.equal((await call({ action: 'apaga' })).json.error.code, 'invalid_input');
    assert.equal((await e.call('share', null, { method: 'GET', token: null })).json.error.code, 'invalid_input');
  });
});

describe('função share: abrir o link', () => {
  it('exige 18+ e o aceite dos Termos e da Política; apelido até 30', async () => {
    const s = await e.newShare(owner);
    for (const extra of [{ accept18: false }, { acceptTerms: false }, { accept18: 'true' }, { acceptTerms: undefined }]) {
      const r = await open(s.code, '198.51.100.5', extra);
      assert.deepEqual([r.status, r.json.error.code], [400, 'invalid_input'], JSON.stringify(extra));
      assert.match(r.json.error.message, /18 anos/);
    }
    const long = await open(s.code, '198.51.100.5', { nickname: 'n'.repeat(31) });
    assert.equal(long.json.error.code, 'invalid_input');
    assert.equal((await open(s.code, '198.51.100.5', { nickname: 42 })).json.error.code, 'invalid_input');
    // 30 caracteres Unicode (não unidades UTF-16): 30 emojis passam, 31 não.
    assert.equal((await open(s.code, '198.51.100.6', { nickname: '🛒'.repeat(31) })).json.error.code, 'invalid_input');
    await resetLimits();
    const emoji = await open(s.code, '198.51.100.6', { nickname: '🛒'.repeat(30) });
    assert.equal(emoji.json.ok, true, JSON.stringify(emoji.json));
    await e.db.query(`delete from public.share_sessions where link_id in (select id from public.share_links where list_id = $1)`, [s.listId]);
    assert.deepEqual(await rows(e.db, `select 1 from public.share_sessions s join public.share_links l on l.id = s.link_id where l.list_id = $1`, [s.listId]), []);
  });

  it('código inexistente, malformado, cancelado ou expirado: MESMO status e MESMO corpo', async () => {
    await resetLimits();
    const cancelled = await e.newShare(owner);
    await e.db.query(`delete from public.rate_limits where bucket = 'list_ops'`);
    const [c] = await as(e.db, { role: 'authenticated', sub: owner }, (d) =>
      rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify([{ op: 'share.cancel', listId: cancelled.listId }])]));
    assert.equal(c.r.ok, true);
    const expired = await e.newShare(owner);
    await e.db.exec('alter table public.share_links disable trigger share_links_guard');
    await e.db.query(`update public.share_links set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where list_id = $1`, [expired.listId]);
    await e.db.exec('alter table public.share_links enable trigger share_links_guard');

    const answers = [];
    for (const [i, code] of ['A'.repeat(43), 'curto', cancelled.code, expired.code, 'x'.repeat(500)].entries()) {
      const r = await open(code, `198.51.100.${30 + i}`);
      answers.push([r.status, JSON.stringify(r.json)]);
    }
    for (const a of answers) assert.deepEqual(a, [410, JSON.stringify(EXPIRED_BODY)]);
    const missing = await call({ action: 'open', accept18: true, acceptTerms: true }, { ip: '198.51.100.40' });
    assert.deepEqual([missing.status, missing.json], [410, EXPIRED_BODY]);
  });

  it(`no máximo ${SHARE_OPEN_IP_LIMIT.max} tentativas por IP (hash) a cada 10 minutos, válidas ou não`, async () => {
    await resetLimits();
    const s = await e.newShare(owner);
    const ip = '198.51.100.50';
    for (let i = 0; i < SHARE_OPEN_IP_LIMIT.max; i++) await open(`chute-${i}`, ip);
    const blocked = await open(s.code, ip);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error.code, 'rate_limited');
    assert.equal((await open(s.code, '198.51.100.51')).json.ok, true, 'outro IP segue');
    // A chave do limite é o hash do IP, nunca o IP.
    const keys = await rows(e.db, `select key from public.rate_limits where bucket = 'share_open_ip'`);
    assert.ok(keys.length >= 1);
    for (const k of keys) assert.match(k.key, /^[0-9a-f]{64}$/);
    await resetLimits();
  });

  it('QA-37: 2 IPs martelando códigos inválidos não impedem um terceiro de abrir com o código certo', async () => {
    await resetLimits();
    const s = await e.newShare(owner);
    for (const ip of ['198.51.100.40', '198.51.100.41']) {
      // Mais que o limite por IP: os primeiros 20 vão ao banco, o resto para na Edge.
      const codes = [];
      for (let i = 0; i < SHARE_OPEN_IP_LIMIT.max + 5; i++) codes.push((await open(randomUUID() + 'xxxxxx', ip)).json.error.code);
      assert.deepEqual([...new Set(codes)], ['share_expired', 'rate_limited'], ip);
    }
    const r = await open(s.code, '198.51.100.42');
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    await resetLimits();
  });

  it('a 6ª sessão: share_full (409)', async () => {
    await resetLimits();
    const s = await e.newShare(owner);
    for (let i = 0; i < 5; i++) assert.equal((await open(s.code, `198.51.100.${60 + i}`)).json.ok, true);
    const r = await open(s.code, '198.51.100.70');
    assert.deepEqual([r.status, r.json.error.code, r.json.error.message], [409, 'share_full', 'Este link já foi aberto em muitos aparelhos.']);
  });
});

describe('função share: sigilo do código e do token', () => {
  it('o código e o token não chegam ao banco nem ao log; só os hashes', async () => {
    await resetLimits();
    const s = await e.newShare(owner);
    /** @type {string[]} */
    const sent = [];
    /** @type {string[]} */
    const logs = [];
    const server = createServer(share, {
      env: ENV,
      fetch: async (input, init) => {
        sent.push(`${String(input)} ${String(init?.body ?? '')}`);
        return e.fake.fetch(input, init);
      },
      log: (m) => logs.push(m),
      maxBodyBytes: SHARE_MAX_BODY_BYTES,
    });
    /** @param {unknown} body */
    const post = async (body) => {
      const res = await server(new Request(`${SUPABASE_URL}/functions/v1/share`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.80' }, body: JSON.stringify(body),
      }));
      return res.json();
    };
    const o = await post({ action: 'open', code: s.code, accept18: true, acceptTerms: true, nickname: 'Zé' });
    assert.equal(o.ok, true, JSON.stringify(o));
    const token = o.data.sessionToken;
    await post({ action: 'read', sessionToken: token });
    await post({ action: 'ops', sessionToken: token, ops: [{ op: 'item.update', id: s.itemId, checked: true }] });
    await post({ action: 'leave', sessionToken: token });
    const wire = sent.join('\n');
    assert.ok(sent.length >= 4);
    assert.ok(!wire.includes(s.code), 'o código não vai ao banco');
    assert.ok(!wire.includes(token), 'o token não vai ao banco');
    assert.ok(!wire.includes('198.51.100.80'), 'nem o IP');
    assert.deepEqual(logs, []);
  });

  it('token de sessão malformado responde igual a sessão morta', async () => {
    for (const sessionToken of [undefined, '', 'a'.repeat(42), 'a'.repeat(44), 'é'.repeat(43), 42]) {
      const r = await call({ action: 'read', sessionToken });
      assert.deepEqual([r.status, r.json], [410, EXPIRED_BODY], String(sessionToken));
    }
  });

  it('read/ops/leave também têm limite por IP (hash)', async () => {
    await resetLimits();
    const s = await e.newShare(owner);
    const { sessionToken } = (await open(s.code, '198.51.100.90')).json.data;
    assert.equal((await call({ action: 'read', sessionToken }, { ip: '198.51.100.91' })).json.ok, true);
    await e.db.query(`update public.rate_limits set hits = 600 where bucket = 'share_ip'`);
    const r = await call({ action: 'read', sessionToken }, { ip: '198.51.100.91' });
    assert.deepEqual([r.status, r.json.error.code], [429, 'rate_limited']);
    await resetLimits();
  });
});

describe('função share e a situação da conta do dono (QA-38)', () => {
  /** @param {string} listId */
  const status = async (listId) => (await rows(e.db, 'select status from public.share_links where list_id = $1', [listId]))[0].status;
  /** Dona + link + sessão aberta. @param {string} name */
  async function setup(name) {
    await resetLimits();
    const id = await e.seedUser(name);
    const s = await e.newShare(id);
    const o = await open(s.code, '198.51.100.120');
    assert.equal(o.json.ok, true);
    return { id, s, token: o.json.data.sessionToken };
  }
  /** @param {string} token */
  const dead = async (token) => {
    const r = await call({ action: 'read', sessionToken: token }, { ip: '198.51.100.121' });
    assert.deepEqual([r.status, r.json], [410, EXPIRED_BODY]);
  };

  it('admin: senha provisória, desativar e reativar cancelam o link; reativar não ressuscita a sessão', async () => {
    await e.seedUser('chefe.link', { role: 'admin', password: ADMIN_PW });
    const admin = await e.tokenFor('chefe.link', ADMIN_PW);
    /** @param {string} action @param {string} userId */
    const adm = async (action, userId) => {
      const r = await e.call('admin', { action, userId }, { token: admin });
      assert.equal(r.json.ok, true, JSON.stringify(r.json));
    };

    const t = await setup('dona.temp');
    await adm('temp_password', t.id);
    assert.equal(await status(t.s.listId), 'cancelled');
    await dead(t.token);

    const d = await setup('dona.desat');
    await adm('deactivate', d.id);
    assert.equal(await status(d.s.listId), 'cancelled');
    await dead(d.token);
    await adm('activate', d.id);
    await dead(d.token);
    const again = await open(d.s.code, '198.51.100.122');
    assert.deepEqual([again.status, again.json], [410, EXPIRED_BODY]);
  });

  it('account.change_password cancela os links da conta', async () => {
    const c = await setup('dona.troca');
    const tok = await e.tokenFor('dona.troca');
    const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: 'Outra-Senha-Bem-Forte-91' }, { token: tok });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.equal(await status(c.s.listId), 'cancelled');
    await dead(c.token);
  });
});

describe('função share: texto que o jsonb recusa (QA-40)', () => {
  /**
   * Servidor share que registra as chamadas ao banco e, como o PostgREST de verdade,
   * responde 400 fora do envelope quando o JSON tem \u0000 ou surrogate solto.
   */
  function strictServer() {
    /** @type {string[]} */
    const rpcs = [];
    const server = createServer(share, {
      env: ENV,
      fetch: async (input, init) => {
        const body = String(init?.body ?? '');
        if (String(input).includes('/rest/v1/rpc/')) rpcs.push(String(input).split('/rpc/')[1]);
        if (/\\u0000|\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])|(?<!\\ud[89ab][0-9a-f]{2})\\ud[c-f][0-9a-f]{2}/i.test(body)) {
          return new Response(JSON.stringify({ code: '22P05', message: 'unsupported Unicode escape sequence' }), { status: 400, headers: { 'content-type': 'application/json' } });
        }
        return e.fake.fetch(input, init);
      },
      log: () => {},
      maxBodyBytes: SHARE_MAX_BODY_BYTES,
    });
    /** @param {unknown} body */
    const post = async (body) => {
      const res = await server(new Request(`${SUPABASE_URL}/functions/v1/share`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.130' }, body: JSON.stringify(body),
      }));
      return { status: res.status, json: await res.json() };
    };
    return { rpcs, post };
  }

  for (const [label, run] of /** @type {const} */ ([['PGlite', 'harness'], ['PostgREST simulado (400)', 'strict']])) {
    it(`op com \\u0000 ou surrogate solto => 400 invalid_input com opIndex, sem ir ao banco (${label})`, async () => {
      await resetLimits();
      const s = await e.newShare(owner);
      const strict = strictServer();
      /** @param {unknown} body */
      const post = run === 'strict' ? strict.post : (/** @type {unknown} */ body) => call(body, { ip: '198.51.100.131' });
      const o = await post({ action: 'open', code: s.code, accept18: true, acceptTerms: true });
      const tok = o.json.data.sessionToken;
      const before = await rows(e.db, 'select count(*)::int n from public.list_items where list_id = $1', [s.listId]);
      const poisoned = [
        { op: 'item.create', id: randomUUID(), listId: s.listId, name: 'Leite\u0000', quantity: 1, unit: 'un' },
        { op: 'item.create', id: randomUUID(), listId: s.listId, name: 'Leite\ud800', quantity: 1, unit: 'un' },
        { op: 'item.create', id: randomUUID(), listId: s.listId, name: 'Leite\udc00 integral', quantity: 1, unit: 'un' },
        { op: 'item.update', id: s.itemId, name: 'ok', 'chave\u0000': 1 },
        { op: 'item.update', id: s.itemId, extra: [[{ fundo: 'x\ud83d' }]] },
      ];
      strict.rpcs.length = 0;
      for (const bad of poisoned) {
        const r = await post({ action: 'ops', sessionToken: tok, ops: [{ op: 'item.update', id: s.itemId, checked: true }, bad] });
        assert.deepEqual([r.status, r.json.ok, r.json.error.code, r.json.error.opIndex], [400, false, 'invalid_input', 1], JSON.stringify(bad));
      }
      if (run === 'strict') assert.deepEqual(strict.rpcs.filter((n) => n.startsWith('share_')), [], 'nenhuma op foi ao banco');
      assert.deepEqual(await rows(e.db, 'select count(*)::int n from public.list_items where list_id = $1', [s.listId]), before);
      // Emoji (par de surrogates válido) passa.
      const fine = await post({ action: 'ops', sessionToken: tok, ops: [{ op: 'item.create', id: randomUUID(), listId: s.listId, name: 'Leite 🥛', quantity: 1, unit: 'un' }] });
      assert.equal(fine.json.ok, true, JSON.stringify(fine.json));
    });

    it(`apelido com surrogate solto ou \\u0000: limpo antes do banco (${label})`, async () => {
      await resetLimits();
      const s = await e.newShare(owner);
      const strict = strictServer();
      /** @param {unknown} body */
      const post = run === 'strict' ? strict.post : (/** @type {unknown} */ body) => call(body, { ip: '198.51.100.132' });
      const o = await post({ action: 'open', code: s.code, accept18: true, acceptTerms: true, nickname: 'Bi\ud800a\u0000 🛒\udfff' });
      assert.equal(o.json.ok, true, JSON.stringify(o.json));
      const [{ nickname }] = await rows(e.db, `select s.nickname from public.share_sessions s join public.share_links l on l.id = s.link_id
        where l.list_id = $1 order by s.created_at desc limit 1`, [s.listId]);
      assert.equal(nickname, 'Bia 🛒');
      const only = await post({ action: 'open', code: s.code, accept18: true, acceptTerms: true, nickname: '\ud800\udc00'.slice(0, 1) });
      assert.equal(only.json.ok, true, 'só surrogate solto = sem apelido');
    });
  }
});

describe('função share e a conta do dono (account)', () => {
  it('account.export traz shareLinks e as marcas, sem hash, código ou token; account.delete apaga links e sessões', async () => {
    await resetLimits();
    const who = await e.seedUser('exporta.link');
    const s = await e.newShare(who);
    const { sessionToken } = (await open(s.code, '198.51.100.100', { nickname: 'Lu' })).json.data;
    await call({ action: 'ops', sessionToken, ops: [{ op: 'item.update', id: s.itemId, checked: true }] }, { ip: '198.51.100.100' });
    const t = await e.tokenFor('exporta.link');
    const ex = await e.call('account', { action: 'export' }, { token: t });
    assert.equal(ex.json.ok, true, JSON.stringify(ex.json));
    assert.equal(ex.json.data.shareLinks.length, 1);
    assert.equal(ex.json.data.shareLinks[0].sessions, 1);
    assert.equal(ex.json.data.lists[0].items[0].shopperNickname, 'Lu');
    const text = JSON.stringify(ex.json);
    for (const secret of [s.code, sessionToken, 'token_hash', 'session_hash']) assert.ok(!text.includes(secret), secret);

    const del = await e.call('account', { action: 'delete', password: STRONG }, { token: t });
    assert.equal(del.json.ok, true, JSON.stringify(del.json));
    assert.deepEqual(await rows(e.db, 'select 1 from public.share_links where owner_id = $1', [who]), []);
    assert.deepEqual(await rows(e.db, 'select 1 from public.share_sessions where owner_id = $1', [who]), []);
    const r = await call({ action: 'read', sessionToken });
    assert.deepEqual([r.status, r.json], [410, EXPIRED_BODY]);
  });
});
