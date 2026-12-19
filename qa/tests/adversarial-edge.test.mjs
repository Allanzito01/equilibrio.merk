// @ts-check
// Testes ADVERSARIAIS das Edge Functions + RLS (Partes 0/1), do ponto de vista
// de quem ataca. Rodam contra o mesmo "Supabase falso" (PGlite + migrations reais)
// dos testes de supabase/tests. Relatório: docs/reviews/p0-p1.md.
//
// Convenção: `finding('QA-xx', ...)` documenta um ACHADO ainda aberto. Ele RODA
// e, enquanto o achado existir, aparece como "# TODO QA-xx ABERTO" sem quebrar o
// `npm test` (ver support/finding.mjs). Corrigido, troque por um teste normal.
//
// Node 18: `describe` não aceita função async; a preparação fica em `before`.
import { before, describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { asUser, rows } from '../../supabase/tests/support/db.mjs';
import { setupEdge, STRONG, ADMIN_PW, ANON_KEY } from '../../supabase/tests/support/edge.mjs';
import { fakeJwt } from '../../supabase/tests/support/fake-supabase.mjs';
import { CONTACT_GLOBAL_LIMIT } from '../../supabase/functions/_shared/handlers/contact.js';
import { finding } from './support/finding.mjs';

/** @typedef {Awaited<ReturnType<typeof setupEdge>>} Edge */

const WRONG = 'Senha-Errada-Total-77';
const INVALID_CREDENTIALS = { ok: false, error: { code: 'invalid_credentials', message: 'Usuário ou senha incorretos.' } };
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
let ipSeq = 0;
/** IP novo a cada chamada (isola os testes do limite por IP). */
const freshIp = () => `198.18.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

/** Quantas chamadas ao password grant do GoTrue o fake recebeu. @param {Edge} e */
const grantCalls = (e) => e.fake.state.calls.filter((c) => c === 'POST /auth/v1/token').length;

/** @param {string} username */
const regBody = (username) => ({
  username, password: STRONG, confirmAge: true, confirmResponsibility: true, acceptTerms: true, termsVersion: '1.1', website: '',
});

// ---------------------------------------------------------------------------
describe('ADV-1 · dados de outro usuário (IDOR / isolamento)', () => {
  /** @type {Edge} */ let e;
  /** @type {string} */ let a;
  /** @type {string} */ let b;
  /** @type {string} */ let tokA;
  before(async () => {
    e = await setupEdge();
    a = await e.seedUser('alice');
    b = await e.seedUser('bruno');
    tokA = await e.tokenFor('alice');
    const tokB = await e.tokenFor('bruno');
    await e.call('contact', { message: 'mensagem privada do bruno' }, { token: tokB, ip: freshIp() });
  });

  it('PostgREST como A: filtrar pelo id de B não devolve nada (profiles, mensagens, audit)', async () => {
    const out = await asUser(e.db, a, async (d) => ({
      prof: (await d.query('select id from public.profiles where id = $1', [b])).rows,
      msgs: (await d.query('select id from public.admin_messages where sender_id = $1', [b])).rows,
      audit: (await d.query('select id from public.audit_log')).rows,
    }));
    assert.deepEqual(out, { prof: [], msgs: [], audit: [] });
  });

  it('PostgREST como A: não altera nem apaga o profile de B', async () => {
    await assert.rejects(asUser(e.db, a, (d) => d.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [b])));
    await assert.rejects(asUser(e.db, a, (d) => d.query('delete from public.profiles where id = $1', [b])));
    const [p] = await rows(e.db, 'select status from public.profiles where id = $1', [b]);
    assert.equal(p.status, 'active');
  });

  it('contact.my_messages ignora sender_id/userId no corpo: A só vê as próprias', async () => {
    const r = await e.call('contact', { action: 'my_messages', userId: b, sender_id: b }, { token: tokA });
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.data, []);
  });

  it('contact: A não consegue enviar mensagem "como B" pelo corpo', async () => {
    await e.call('contact', { message: 'forjada', sender_id: b, senderId: b, userId: b }, { token: tokA, ip: freshIp() });
    const [m] = await rows(e.db, `select sender_id from public.admin_messages where message = 'forjada'`);
    assert.equal(m.sender_id, a);
  });

  it('account.export com userId de B devolve só os dados de A', async () => {
    const r = await e.call('account', { action: 'export', userId: b, id: b }, { token: tokA });
    assert.equal(r.json.data.account.username, 'alice');
    assert.ok(!JSON.stringify(r.json.data).includes('bruno'));
  });

  it('account.delete com userId de B (e senha de A) apaga só A; o token de A morre', async () => {
    const r = await e.call('account', { action: 'delete', password: STRONG, userId: b }, { token: tokA, ip: freshIp() });
    assert.equal(r.json.ok, true);
    const left = await rows(e.db, 'select username from public.profiles order by username');
    assert.deepEqual(left.map((x) => x.username), ['bruno']);
    const again = await e.call('account', { action: 'export' }, { token: tokA });
    assert.equal(again.json.error.code, 'forbidden');
  });
});

// ---------------------------------------------------------------------------
describe('ADV-2 · contas pending/disabled tentando acessar', () => {
  /** @type {Edge} */ let e;
  /** @type {string} */ let pend;
  /** @type {string} */ let carla;
  /** @type {string} */ let tokCarla;
  before(async () => {
    e = await setupEdge();
    pend = await e.seedUser('pendente', { status: 'pending' });
    await e.seedUser('inativo', { status: 'disabled' });
    await e.db.query(`update public.profiles set disabled_reason = 'inactivity' where username = 'inativo'`);
    carla = await e.seedUser('carla');
    tokCarla = await e.tokenFor('carla');
  });

  it('pending com a senha CERTA não recebe sessão (nem fica sessão no GoTrue)', async () => {
    const r = await e.call('login', { username: 'pendente', password: STRONG }, { ip: freshIp() });
    assert.equal(r.json.error.code, 'pending_approval');
    assert.equal(r.json.data, undefined);
    const s = await rows(e.db, 'select 1 from auth.sessions where user_id = $1', [pend]);
    assert.equal(s.length, 0);
  });

  it('desativada por inatividade com a senha certa => account_disabled, sem sessão', async () => {
    const r = await e.call('login', { username: 'inativo', password: STRONG }, { ip: freshIp() });
    assert.equal(r.json.error.code, 'account_disabled');
    assert.equal(r.json.data, undefined);
  });

  it('token emitido ANTES da desativação: Edge Functions e RLS recusam na hora', async () => {
    // Desativação feita direto no banco (sem derrubar sessões), o pior caso:
    // o access token continua "válido" no GoTrue, mas o status manda.
    await e.db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [carla]);
    const exp = await e.call('account', { action: 'export' }, { token: tokCarla });
    assert.equal(exp.json.error.code, 'account_disabled');
    const my = await e.call('contact', { action: 'my_messages' }, { token: tokCarla });
    assert.equal(my.json.error.code, 'account_disabled');
    const adm = await e.call('admin', { action: 'list_users' }, { token: tokCarla });
    assert.equal(adm.json.error.code, 'forbidden');
    const [{ active }] = await asUser(e.db, carla, (d) => rows(d, 'select public.is_active_user() as active'));
    assert.equal(active, false);
  });

  it('conta desativada não consegue trocar a senha para "se reativar"', async () => {
    const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: 'Outra-Senha-Forte-31' }, { token: tokCarla });
    assert.equal(r.json.error.code, 'account_disabled');
  });

  it('pending/disabled não leem audit nem mensagens de ninguém', async () => {
    const out = await asUser(e.db, pend, async (d) => ({
      audit: (await d.query('select 1 from public.audit_log')).rows.length,
      msgs: (await d.query('select 1 from public.admin_messages')).rows.length,
      profiles: (await d.query('select username from public.profiles')).rows,
    }));
    assert.deepEqual(out, { audit: 0, msgs: 0, profiles: [{ username: 'pendente' }] });
  });
});

// ---------------------------------------------------------------------------
describe('ADV-3 · escalar para admin', () => {
  /** @type {Edge} */ let e;
  /** @type {string} */ let admin;
  /** @type {string} */ let admin2;
  /** @type {string} */ let user;
  /** @type {string} */ let tokUser;
  /** @type {string} */ let tokAdmin;
  before(async () => {
    e = await setupEdge();
    admin = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    admin2 = await e.seedUser('chefe2', { role: 'admin', password: ADMIN_PW });
    user = await e.seedUser('comum');
    tokUser = await e.tokenFor('comum');
    tokAdmin = await e.tokenFor('chefe', ADMIN_PW);
  });

  it('register com role/status/is_admin/metadata no corpo => conta continua user/pending', async () => {
    const r = await e.call(
      'register',
      {
        ...regBody('esperto'), role: 'admin', status: 'active', is_admin: true,
        user_metadata: { role: 'admin' }, app_metadata: { role: 'admin' },
      },
      { ip: freshIp() },
    );
    assert.equal(r.json.ok, true);
    const [p] = await rows(e.db, `select role, status from public.profiles where username = 'esperto'`);
    assert.deepEqual(p, { role: 'user', status: 'pending' });
  });

  it('cliente (authenticated) não muda o próprio role nem limpa must_change_password por UPDATE direto', async () => {
    await assert.rejects(asUser(e.db, user, (d) => d.query(`update public.profiles set role = 'admin' where id = $1`, [user])));
    await assert.rejects(asUser(e.db, user, (d) => d.query(`update public.profiles set must_change_password = false where id = $1`, [user])));
    const [p] = await rows(e.db, 'select role from public.profiles where id = $1', [user]);
    assert.equal(p.role, 'user');
  });

  for (const sql of [
    `select public.admin_revoke_sessions('${ZERO_UUID}')`,
    `select public.admin_revoke_other_sessions('${ZERO_UUID}', null)`,
    `select * from public.admin_audit_feed(10, null)`,
    `select * from public.admin_messages_feed(10)`,
    `select public.custom_access_token_hook('{"user_id":"${ZERO_UUID}","claims":{}}'::jsonb)`,
    `select public.job_disable_inactive()`,
    `select public.login_register_success('chefe')`,
    `select public.count_pending_profiles()`,
    `insert into public.audit_log (event) values ('activate')`,
    `select * from public.login_attempts`,
    `select * from public.rate_limits`,
  ]) {
    it(`cliente (authenticated) é barrado: ${sql.slice(0, 70)}`, async () => {
      await assert.rejects(asUser(e.db, user, (d) => d.query(sql)), /permission denied|não permitido/);
    });
  }

  it('Edge admin: anon key, assinatura forjada ou claims de service_role/admin => forbidden', async () => {
    const forged = [
      ANON_KEY,
      fakeJwt({ role: 'service_role' }),
      fakeJwt({ sub: admin, role: 'authenticated', session_id: 'x' }).replace('fakesig', 'assinatura-forjada'),
      fakeJwt({ sub: admin, role: 'authenticated', app_metadata: { role: 'admin' } }),
      'nao-e-um-jwt',
    ];
    for (const token of forged) {
      const r = await e.call('admin', { action: 'list_users' }, { token });
      assert.equal(r.json.error.code, 'forbidden', `token aceito indevidamente: ${token.slice(0, 30)}`);
    }
  });

  it('usuário comum: todas as ações de admin => forbidden, e o corpo nem é olhado', async () => {
    for (const action of ['list_users', 'activate', 'deactivate', 'temp_password', 'audit', 'messages', 'reply_message', 'xyz']) {
      const r = await e.call('admin', { action, userId: admin2 }, { token: tokUser });
      assert.equal(r.json.error.code, 'forbidden', action);
    }
    const raw = await e.call('admin', null, { token: tokUser, raw: '[1,2,3]' });
    assert.equal(raw.json.error.code, 'forbidden');
  });

  it('poluição de protótipo no corpo não dá papel de admin', async () => {
    const r = await e.call('admin', null, { token: tokUser, raw: '{"__proto__":{"role":"admin","status":"active"},"action":"list_users"}' });
    assert.equal(r.json.error.code, 'forbidden');
  });

  it('admin não gerencia outro admin (nem a si mesmo) pelo painel', async () => {
    for (const action of ['deactivate', 'temp_password', 'activate']) {
      for (const target of [admin2, admin]) {
        const r = await e.call('admin', { action, userId: target }, { token: tokAdmin });
        assert.equal(r.json.error.code, 'forbidden', `${action} em admin`);
      }
    }
  });

  it('admin desativado perde o painel na hora (token antigo)', async () => {
    await e.db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [admin]);
    const r = await e.call('admin', { action: 'list_users' }, { token: tokAdmin });
    assert.equal(r.json.error.code, 'forbidden');
    await e.db.query(`update public.profiles set status = 'active', disabled_reason = null where id = $1`, [admin]);
  });

  it('admin com senha provisória não usa o painel antes de trocar', async () => {
    await e.db.query('update public.profiles set must_change_password = true where id = $1', [admin]);
    const r = await e.call('admin', { action: 'list_users' }, { token: tokAdmin });
    assert.equal(r.json.error.code, 'must_change_password');
    await e.db.query('update public.profiles set must_change_password = false where id = $1', [admin]);
  });
});

// ---------------------------------------------------------------------------
describe('ADV-4 · força bruta (bloqueio após 5)', () => {
  /** @type {Edge} */ let e;
  /** @type {string} */ let vitima;
  /** @type {string} */ let tokVitima;
  before(async () => {
    e = await setupEdge();
    await e.seedUser('daniel');
    vitima = await e.seedUser('vitima');
    tokVitima = await e.tokenFor('vitima');
  });

  it('variações de maiúsculas/espaços contam para o MESMO bloqueio, e trocar de IP não ajuda', async () => {
    for (const username of ['daniel', 'DANIEL', ' Daniel ', 'daNiel\t', 'DaNiEl']) {
      await e.call('login', { username, password: WRONG }, { ip: freshIp() });
    }
    const r = await e.call('login', { username: 'daniel', password: STRONG }, { ip: freshIp() });
    assert.equal(r.json.error.code, 'locked');
  });

  it('durante o bloqueio a senha nem chega ao GoTrue (não há "oráculo" de senha)', async () => {
    const before = grantCalls(e);
    for (let i = 0; i < 3; i += 1) await e.call('login', { username: 'daniel', password: `chute-${i}-Abcdefgh` }, { ip: freshIp() });
    assert.equal(grantCalls(e), before);
  });

  it('confirmação de senha em "Minha conta" também bloqueia após 5 (não vira atalho de força bruta)', async () => {
    let last;
    for (let i = 0; i < 6; i += 1) {
      last = await e.call('account', { action: 'delete', password: `chute-${i}-Abcdefgh` }, { token: tokVitima, ip: freshIp() });
    }
    assert.equal(last?.json.error.code, 'locked');
    const found = await rows(e.db, 'select 1 from public.profiles where id = $1', [vitima]);
    assert.equal(found.length, 1, 'a conta não pode ter sido excluída');
  });
});

// ---------------------------------------------------------------------------
describe('ADV-5 · enumeração de usuários', () => {
  /** @type {Edge} */ let e;
  before(async () => {
    e = await setupEdge();
    await e.seedUser('existe');
    await e.seedUser('pend.x', { status: 'pending' });
    await e.seedUser('desl.x', { status: 'disabled' });
    await e.seedUser('admin.x', { role: 'admin', password: ADMIN_PW });
  });

  it('senha errada: inexistente, ativo, pending, disabled, admin e lixo dão resposta IDÊNTICA', async () => {
    for (const username of ['nao.existe.mesmo', 'existe', 'pend.x', 'desl.x', 'admin.x', "x' or '1'='1", 'a'.repeat(31)]) {
      const r = await e.call('login', { username, password: WRONG }, { ip: freshIp() });
      assert.equal(r.status, 401, username);
      assert.deepEqual(r.json, INVALID_CREDENTIALS, username);
    }
  });

  it('bloqueio: conta existente e inexistente dão a MESMA resposta', async () => {
    const out = [];
    for (const username of ['existe', 'fantasma.total']) {
      let r;
      for (let i = 0; i < 6; i += 1) r = await e.call('login', { username, password: WRONG }, { ip: freshIp() });
      out.push({ status: r?.status, json: r?.json });
    }
    assert.deepEqual(out[0], out[1]);
    assert.equal(out[0].json.error.code, 'locked');
  });

  it('register revela "nome em uso" (inevitável), mas cada sondagem gasta o limite por IP', async () => {
    const ip = freshIp();
    const codes = [];
    for (const u of ['existe', 'pend.x', 'desl.x', 'admin.x', 'existe', 'admin.x']) {
      const r = await e.call('register', regBody(u), { ip });
      codes.push(r.json.error?.code);
    }
    assert.deepEqual(codes, ['username_taken', 'username_taken', 'username_taken', 'username_taken', 'username_taken', 'rate_limited']);
  });

  it('respostas de erro não ecoam o username nem detalhes internos', async () => {
    const r = await e.call('login', { username: 'existe', password: WRONG }, { ip: freshIp() });
    assert.ok(!JSON.stringify(r.json).includes('existe'));
    assert.ok(!/postgres|sql|gotrue|stack/i.test(JSON.stringify(r.json)));
  });
});

// ---------------------------------------------------------------------------
describe('ADV-6 · honeypot / robô', () => {
  /** @type {Edge} */ let e;
  before(async () => {
    e = await setupEdge();
  });

  it('register: qualquer valor no honeypot finge sucesso e não cria nada', async () => {
    const values = ['http://spam.example', ' ', '0', 0, false, true, [], {}];
    for (const [i, website] of values.entries()) {
      const r = await e.call('register', { ...regBody(`robo${i}`), website }, { ip: freshIp() });
      assert.deepEqual(r.json, { ok: true, data: { status: 'pending' } }, JSON.stringify(website));
    }
    const created = await rows(e.db, `select 1 from public.profiles where username like 'robo%'`);
    assert.equal(created.length, 0);
  });

  it('contact: honeypot preenchido finge sucesso e não grava', async () => {
    for (const website of ['x', ' ', 1]) {
      const r = await e.call('contact', { message: 'compre já', website }, { ip: freshIp() });
      assert.deepEqual(r.json, { ok: true, data: null });
    }
    const n = await rows(e.db, `select 1 from public.admin_messages where message = 'compre já'`);
    assert.equal(n.length, 0);
  });

  it('contact anônimo: 6ª mensagem na hora do mesmo IP => rate_limited', async () => {
    const ip = freshIp();
    const codes = [];
    for (let i = 0; i < 6; i += 1) codes.push((await e.call('contact', { message: `oi ${i}` }, { ip })).json.error?.code ?? 'ok');
    assert.deepEqual(codes, ['ok', 'ok', 'ok', 'ok', 'ok', 'rate_limited']);
  });
});

// ---------------------------------------------------------------------------
describe('ADV-7 · XSS e injeção na entrada', () => {
  /** @type {Edge} */ let e;
  /** @type {string} */ let admin;
  /** @type {string} */ let tokAdmin;
  before(async () => {
    e = await setupEdge();
    admin = await e.seedUser('adm', { role: 'admin', password: ADMIN_PW });
    tokAdmin = await e.tokenFor('adm', ADMIN_PW);
  });

  for (const username of [
    '<script>alert(1)</script>', '"><img src=x onerror=alert(1)>', "ana'--", 'ana%00', 'ana\u0000x',
    '\u0430na' /* "а" cirílico */, 'ana souza', 'ana\u202esouza', '../admin', 'ana@x.com',
  ]) {
    it(`register recusa username malicioso: ${JSON.stringify(username)}`, async () => {
      const r = await e.call('register', regBody(username), { ip: freshIp() });
      assert.equal(r.json.error?.code, 'invalid_input');
    });
  }

  it('username malicioso no login: resposta genérica e nem chega ao GoTrue', async () => {
    const before = grantCalls(e);
    const r = await e.call('login', { username: '<script>x</script>', password: WRONG }, { ip: freshIp() });
    assert.deepEqual(r.json, INVALID_CREDENTIALS);
    assert.equal(grantCalls(e), before);
  });

  it('mensagem de contato com HTML é guardada como TEXTO (escapar é papel do front) e sem bidi/controle', async () => {
    const payload = '<img src=x onerror=alert(1)><script>alert(2)</script>\u202eabc\u0007';
    await e.call('contact', { message: payload, nickname: '<b>"apelido"</b>' }, { ip: freshIp() });
    const r = await e.call('admin', { action: 'messages' }, { token: tokAdmin });
    const m = r.json.data.find((/** @type {any} */ x) => x.message.startsWith('<img'));
    assert.equal(m.message, '<img src=x onerror=alert(1)><script>alert(2)</script>abc');
    assert.equal(m.nickname, '<b>"apelido"</b>');
  });

  it('admin.audit: before/limit com injeção => invalid_input; limite gigante é cortado', async () => {
    for (const body of [{ before: '1 or 1=1' }, { before: '1;drop table x' }, { before: 5 }, { limit: '10' }, { limit: -1 }, { limit: 1.5 }]) {
      const r = await e.call('admin', { action: 'audit', ...body }, { token: tokAdmin });
      assert.equal(r.json.error?.code, 'invalid_input', JSON.stringify(body));
    }
    const big = await e.call('admin', { action: 'audit', limit: 10 ** 9 }, { token: tokAdmin });
    assert.equal(big.json.ok, true);
  });

  it('userId/messageId que não são UUID => invalid_input (sem chegar ao PostgREST)', async () => {
    for (const userId of ['1 or 1=1', `${admin}&role=eq.admin`, '*', '']) {
      const r = await e.call('admin', { action: 'activate', userId }, { token: tokAdmin });
      assert.equal(r.json.error?.code, 'invalid_input', userId);
    }
    const r = await e.call('admin', { action: 'reply_message', messageId: 'id=neq.0', reply: 'x' }, { token: tokAdmin });
    assert.equal(r.json.error?.code, 'invalid_input');
  });
});

// ---------------------------------------------------------------------------
describe('ADV-8 · camada HTTP (CSRF/CORS)', () => {
  /** @type {Edge} */ let e;
  before(async () => {
    e = await setupEdge();
  });

  for (const origin of ['null', 'https://app.equilibrio.example.evil.com', 'https://evil.example', 'http://app.equilibrio.example']) {
    it(`origem não autorizada é recusada no servidor: ${origin}`, async () => {
      const r = await e.call('contact', { message: 'oi' }, { origin, ip: freshIp() });
      assert.equal(r.json.error?.code, 'forbidden');
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    });
  }

  it('"requisição simples" de formulário (text/plain, form-urlencoded, multipart) é recusada', async () => {
    for (const contentType of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const r = await e.call('contact', null, { contentType, raw: '{"message":"oi"}', ip: freshIp() });
      assert.equal(r.json.error?.code, 'invalid_input', contentType);
    }
  });
});

// ---------------------------------------------------------------------------
// ACHADOS CORRIGIDOS — viraram testes normais (protegem contra regressão).
// ---------------------------------------------------------------------------
// QA-03 (médio, CORRIGIDO): clientIp() usa o cf-connecting-ip ou o último salto
// do X-Forwarded-For (o que o gateway acrescenta), nunca o 1º (do cliente).
test(
  '[QA-03] ADV-4 · limite por IP não pode ser driblado trocando o 1º valor do X-Forwarded-For enviado pelo cliente',
  async () => {
    const g = await setupEdge();
    const realIp = '203.0.113.200';
    let last;
    for (let i = 0; i < 21; i += 1) {
      // O cliente manda "X-Forwarded-For: <qualquer coisa>"; o gateway acrescenta o IP real no fim.
      last = await g.call('login', { username: `alvo${i}`, password: WRONG }, { ip: `10.${i}.0.1, ${realIp}` });
    }
    assert.equal(last?.json.error.code, 'locked', '21 falhas do mesmo IP real deveriam bloquear o IP');
  },
);

// QA-02 (alto, CORRIGIDO na 0008): com a senha provisória (que o admin conhece)
// a conta não é "ativa" para o RLS até o próprio usuário trocar a senha.
test(
  '[QA-02] ADV-9 · enquanto a senha provisória (que o admin conhece) não for trocada, is_active_user() é false',
  async () => {
    const e = await setupEdge();
    const user = await e.seedUser('eva', { mustChange: true });
    const [{ active }] = await asUser(e.db, user, (d) => rows(d, 'select public.is_active_user() as active'));
    assert.equal(active, false);
  },
);

// ---------------------------------------------------------------------------
// ACHADOS NOVOS DA RE-VERIFICAÇÃO — ver docs/reviews/p0-p1.md §Re-verificação.
// ---------------------------------------------------------------------------
// QA-14 (baixo, regressão do QA-03): o teto global de contato (200/dia) soma as
// mensagens ANÔNIMAS. Com 6 conexões (5/h cada = o teto anônimo de 30/h), em
// ~7 horas um atacante esgota o teto do dia e quem está LOGADO não consegue mais
// falar com o administrador até o dia seguinte.
finding(
  'QA-14',
  'ADV-10 · mensagens anônimas (de poucas conexões) não podem esgotar o canal de contato de quem está logado',
  async () => {
    const e = await setupEdge();
    const attackerIps = ['198.18.0.1', '198.18.0.2', '198.18.0.3', '198.18.0.4', '198.18.0.5', '198.18.0.6'];
    let sent = 0;
    while (sent < CONTACT_GLOBAL_LIMIT.max) {
      for (const ip of attackerIps) {
        for (let i = 0; i < 5; i += 1) {
          const r = await e.call('contact', { message: `spam ${sent}` }, { ip });
          if (r.json.ok) sent += 1;
        }
      }
      // "Passa 1 hora" para os limites por IP e o teto anônimo (a janela de 24 h do teto global fica).
      await e.db.query(
        `update public.rate_limits set window_start = window_start - interval '61 minutes' where bucket <> 'contact_global'`,
      );
    }
    await e.seedUser('ana');
    const tok = await e.tokenFor('ana');
    const r = await e.call('contact', { message: 'preciso de ajuda' }, { token: tok, ip: '203.0.113.50' });
    assert.equal(r.json.ok, true, `logado barrado depois de ${sent} anônimas: ${JSON.stringify(r.json)}`);
  },
);
