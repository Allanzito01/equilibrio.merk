// @ts-check
// Correções da revisão de QA (docs/reviews/p0-p1.md): QA-01 (preparo), QA-02,
// QA-03, QA-04, QA-05, QA-06 e QA-10. Cada describe protege contra regressão.
import './support/webcrypto.mjs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setupEdge, STRONG, ADMIN_PW, SALT } from './support/edge.mjs';
import { as, asUser, createDb, createUser, rows } from './support/db.mjs';
import { clientIp, pseudonymousIp } from '../functions/_shared/http.js';
import { hashIp } from '../functions/_shared/crypto.js';
import { CURRENT_TERMS_VERSION, REGISTER_GLOBAL_LIMIT } from '../functions/_shared/handlers/register.js';
import { CONTACT_ANON_GLOBAL_LIMIT } from '../functions/_shared/handlers/contact.js';

const here = dirname(fileURLToPath(import.meta.url));
const supabaseDir = join(here, '..');
const WRONG = 'Senha-Errada-Total-77';
const NEW_PW = 'Outra-Senha-Bem-Forte-31';

/** @param {string} username */
const regBody = (username) => ({
  username, password: STRONG, confirmAge: true, confirmResponsibility: true, acceptTerms: true, termsVersion: CURRENT_TERMS_VERSION, website: '',
});
let ipSeq = 0;
const freshIp = () => `198.51.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

// ---------------------------------------------------------------------------
describe('QA-02 · senha provisória não dá acesso a dados de app', () => {
  it('com must_change_password, is_active_user() e is_admin() são false; após a troca, true', async () => {
    const e = await setupEdge();
    const eva = await e.seedUser('eva', { mustChange: true });
    const adm = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW, mustChange: true });
    const flags = async (/** @type {string} */ id) =>
      (await asUser(e.db, id, (d) => rows(d, 'select public.is_active_user() as active, public.is_admin() as admin')))[0];
    assert.deepEqual(await flags(eva), { active: false, admin: false });
    assert.deepEqual(await flags(adm), { active: false, admin: false });

    // O login ainda entrega a sessão (precisa dela para trocar a senha)...
    const tok = await e.tokenFor('eva');
    const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: NEW_PW }, { token: tok });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    // ...e só depois da troca a conta passa a ver os dados.
    assert.deepEqual(await flags(eva), { active: true, admin: false });
  });

  it('admin com senha provisória não lê profiles, mensagens nem audit pelo PostgREST', async () => {
    const e = await setupEdge();
    await e.seedUser('ana');
    const adm = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW, mustChange: true });
    const seen = await asUser(e.db, adm, async (d) => ({
      prof: (await d.query(`select id from public.profiles where username = 'ana'`)).rows.length,
      audit: (await d.query('select id from public.audit_log')).rows.length,
      msgs: (await d.query('select id from public.admin_messages')).rows.length,
    }));
    assert.deepEqual(seen, { prof: 0, audit: 0, msgs: 0 });
  });
});

// ---------------------------------------------------------------------------
describe('QA-03 · IP confiável e tetos globais', () => {
  const req = (/** @type {Record<string,string>} */ h) => new Request('https://x', { headers: h });

  it('clientIp: cf-connecting-ip > último salto do X-Forwarded-For > unknown', () => {
    // O 1º valor do XFF é do cliente (forjável); o gateway acrescenta o real no fim.
    assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' })), '203.0.113.9');
    assert.equal(clientIp(req({ 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9');
    assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9', 'cf-connecting-ip': '2001:db8::1' })), '2001:db8::1');
    assert.equal(clientIp(req({ 'x-forwarded-for': '9.9.9.9, 203.0.113.9, 10.0.0.1' }), 2), '203.0.113.9');
    assert.equal(clientIp(req({ 'x-forwarded-for': '203.0.113.9' }), 3), 'unknown');
    assert.equal(clientIp(req({})), 'unknown');
    // Lixo nunca vira "IP" (nem 500 chars, nem texto, nem um cf-connecting-ip inválido).
    assert.equal(clientIp(req({ 'x-forwarded-for': 'a'.repeat(500) })), 'unknown');
    assert.equal(clientIp(req({ 'x-forwarded-for': '1.1.1.1, <script>' })), 'unknown');
    assert.equal(clientIp(req({ 'cf-connecting-ip': 'nada a ver', 'x-forwarded-for': '203.0.113.9' })), '203.0.113.9');
  });

  it('login: trocar o 1º valor do X-Forwarded-For não dribla o bloqueio de 20 falhas por IP', async () => {
    const e = await setupEdge();
    let last;
    for (let i = 0; i < 21; i += 1) {
      last = await e.call('login', { username: `alvo${i}`, password: WRONG }, { ip: `10.${i}.0.1, 203.0.113.200` });
    }
    assert.equal(last?.json.error.code, 'locked');
    // Outro IP real segue livre.
    const other = await e.call('login', { username: 'alvo0', password: WRONG }, { ip: '10.0.0.1, 203.0.113.201' });
    assert.equal(other.json.error.code, 'invalid_credentials');
  });

  it('TRUSTED_PROXY_HOPS escolhe o salto contando da direita', async () => {
    const e = await setupEdge({ env: { TRUSTED_PROXY_HOPS: '2' } });
    for (let i = 0; i < 20; i += 1) {
      await e.call('login', { username: `x${i}`, password: WRONG }, { ip: `10.${i}.0.1, 203.0.113.50, 10.99.0.${i}` });
    }
    const r = await e.call('login', { username: 'y', password: WRONG }, { ip: '8.8.8.8, 203.0.113.50, 10.99.0.200' });
    assert.equal(r.json.error.code, 'locked');
  });

  it(`register: teto global de ${REGISTER_GLOBAL_LIMIT.max}/h vale mesmo com um IP diferente por cadastro`, async () => {
    const e = await setupEdge();
    for (let i = 0; i < REGISTER_GLOBAL_LIMIT.max; i += 1) {
      const r = await e.call('register', regBody(`pessoa${i}`), { ip: freshIp() });
      assert.equal(r.json.ok, true, `${i}: ${JSON.stringify(r.json)}`);
      // Aprova na hora para o teto de 20 pendentes não ser o que barra.
      await e.db.query(`update public.profiles set status = 'active' where username = $1`, [`pessoa${i}`]);
    }
    const r = await e.call('register', regBody('pessoa999'), { ip: freshIp() });
    assert.equal(r.json.error.code, 'rate_limited');
    assert.match(r.json.error.message, /agora/);
    assert.equal((await rows(e.db, `select count(*)::int as n from public.profiles where username = 'pessoa999'`))[0].n, 0);
  });

  it(`contact: anônimo tem teto global de ${CONTACT_ANON_GLOBAL_LIMIT.max} a cada ${CONTACT_ANON_GLOBAL_LIMIT.windowSeconds / 60} min; quem está logado não é barrado por ele`, async () => {
    const e = await setupEdge();
    for (let i = 0; i < CONTACT_ANON_GLOBAL_LIMIT.max; i += 1) {
      const r = await e.call('contact', { message: `oi ${i}` }, { ip: freshIp() });
      assert.equal(r.json.ok, true, `${i}: ${JSON.stringify(r.json)}`);
    }
    const blocked = await e.call('contact', { message: 'mais uma' }, { ip: freshIp() });
    assert.equal(blocked.json.error.code, 'rate_limited');

    await e.seedUser('ana');
    const tok = await e.tokenFor('ana');
    const logged = await e.call('contact', { message: 'sou eu' }, { token: tok, ip: freshIp() });
    assert.equal(logged.json.ok, true);
  });

  it('contact (QA-14): o teto anônimo tem janela curta e se recupera sozinho', async () => {
    const e = await setupEdge();
    assert.ok(CONTACT_ANON_GLOBAL_LIMIT.windowSeconds <= 900, 'janela curta (até 15 min)');
    for (let i = 0; i < CONTACT_ANON_GLOBAL_LIMIT.max; i += 1) await e.call('contact', { message: `spam ${i}` }, { ip: freshIp() });
    // Chamadas negadas durante a janela NÃO a estendem.
    for (let i = 0; i < 20; i += 1) await e.call('contact', { message: 'insiste' }, { ip: freshIp() });
    assert.equal((await e.call('contact', { message: 'ainda?' }, { ip: freshIp() })).json.error.code, 'rate_limited');
    // Passa a janela curta: o visitante volta a conseguir.
    await e.db.query(
      `update public.rate_limits set window_start = window_start - make_interval(secs => $1) where bucket = 'contact_anon_global'`,
      [CONTACT_ANON_GLOBAL_LIMIT.windowSeconds + 1],
    );
    const r = await e.call('contact', { message: 'esqueci a senha' }, { ip: freshIp() });
    assert.deepEqual(r.json, { ok: true, data: null });
  });

  it('contact (QA-14): quem está logado não tem teto global, só o por conta (10/dia) e o por conexão', async () => {
    const e = await setupEdge();
    await e.seedUser('ana');
    const tok = await e.tokenFor('ana');
    // Mesmo com o teto anônimo esgotado e um contador global antigo enorme, o logado fala com o admin.
    await e.db.query(`insert into public.rate_limits (bucket, key, window_start, hits) values
      ('contact_anon_global', 'all', now(), 9999), ('contact_global', 'all', now(), 9999)`);
    const r = await e.call('contact', { message: 'preciso de ajuda' }, { token: tok, ip: freshIp() });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.deepEqual(await rows(e.db, `select count(*)::int as n from public.rate_limits where bucket = 'contact_global' and hits > 9999`), [{ n: 0 }]);
    // O limite por conta continua: 10/dia.
    for (let i = 0; i < 9; i += 1) await e.call('contact', { message: `m${i}` }, { token: tok, ip: freshIp() });
    const over = await e.call('contact', { message: 'a 11ª' }, { token: tok, ip: freshIp() });
    assert.equal(over.json.error.code, 'rate_limited');
  });
});

// ---------------------------------------------------------------------------
describe('QA-04 · o IP real não vai para o GoTrue; limpeza dos dados do GoTrue', () => {
  it('password grant leva um IP PSEUDÔNIMO (fd00::/8), estável por IP real; auth.sessions não guarda o real', async () => {
    const e = await setupEdge();
    await e.seedUser('ana');
    const real = '203.0.113.77';
    const r = await e.call('login', { username: 'ana', password: STRONG }, { ip: `6.6.6.6, ${real}` });
    assert.equal(r.json.ok, true);
    const expected = pseudonymousIp(await hashIp(real, SALT));
    assert.match(expected, /^fd[0-9a-f]{2}(:[0-9a-f]{4}){7}$/);
    const sent = e.fake.state.grants.map((g) => g.xff);
    assert.deepEqual(sent, [expected]);
    const sessions = await rows(e.db, 'select host(ip) as ip from auth.sessions');
    assert.ok(sessions.length > 0);
    for (const s of sessions) {
      assert.notEqual(s.ip, real);
      assert.ok(!String(s.ip).includes('203.0.113'), String(s.ip));
    }
    // Outro IP real => outro pseudônimo (o limite do GoTrue continua "por pessoa").
    assert.notEqual(pseudonymousIp(await hashIp('203.0.113.78', SALT)), expected);
  });

  it('job_scrub_auth_data: apaga o log técnico do GoTrue com mais de 7 dias e zera IP/navegador das sessões', async () => {
    const db = await createDb();
    const id = await createUser(db, 'ana');
    await db.query(`insert into auth.sessions (user_id, ip, user_agent) values ($1, '203.0.113.5', 'Firefox')`, [id]);
    await db.query(`insert into auth.audit_log_entries (ip_address, created_at) values
      ('203.0.113.5', now() - interval '8 days'), ('203.0.113.6', now() - interval '1 day')`);
    const [{ out }] = await rows(db, 'select public.job_scrub_auth_data() as out');
    assert.equal(out, 'audit_log_entries=1 sessions=1');
    assert.deepEqual(await rows(db, 'select ip_address from auth.audit_log_entries'), [{ ip_address: '203.0.113.6' }]);
    assert.deepEqual(await rows(db, 'select ip, user_agent from auth.sessions'), [{ ip: null, user_agent: null }]);
  });

  it('job_scrub_auth_data não quebra o cron se o projeto não permitir mexer nas tabelas do auth', async () => {
    const db = await createDb();
    await db.query('drop table auth.audit_log_entries');
    await db.query('alter table auth.sessions drop column user_agent');
    const [{ out }] = await rows(db, 'select public.job_scrub_auth_data() as out');
    assert.equal(out, 'audit_log_entries=sem_permissao sessions=sem_permissao');
  });

  it('rotinas novas não são executáveis por anon, authenticated nem service_role', async () => {
    const db = await createDb();
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const fn of ['job_scrub_auth_data', 'job_purge_stale_pending']) {
        await assert.rejects(as(db, { role: /** @type {any} */ (role) }, (d) => d.query(`select public.${fn}()`)), /permission denied/, `${role} ${fn}`);
      }
    }
  });

  it('migration 0008 agenda as duas rotinas novas no pg_cron', () => {
    const sql = readFileSync(join(supabaseDir, 'migrations', '0008_qa_fixes.sql'), 'utf8');
    assert.match(sql, /cron\.schedule\('equilibrio_purge_stale_pending'/);
    assert.match(sql, /cron\.schedule\('equilibrio_scrub_auth_data'/);
  });
});

// ---------------------------------------------------------------------------
describe('QA-05 · admin.delete_user e retenção de 30 dias para pendentes', () => {
  /** @param {Awaited<ReturnType<typeof setupEdge>>} e @param {string} id */
  const exists = async (e, id) => ({
    user: (await rows(e.db, 'select count(*)::int as n from auth.users where id = $1', [id]))[0].n,
    profile: (await rows(e.db, 'select count(*)::int as n from public.profiles where id = $1', [id]))[0].n,
    msgs: (await rows(e.db, 'select count(*)::int as n from public.admin_messages where sender_id = $1', [id]))[0].n,
    sessions: (await rows(e.db, 'select count(*)::int as n from auth.sessions where user_id = $1', [id]))[0].n,
  });
  const gone = { user: 0, profile: 0, msgs: 0, sessions: 0 };

  for (const status of /** @type {const} */ (['pending', 'active', 'disabled'])) {
    it(`exclui conta ${status} com a mesma cascata do account.delete; audit account_delete com actor = admin`, async () => {
      const e = await setupEdge();
      const adm = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
      const victim = await e.seedUser('joao.13');
      const vtok = await e.tokenFor('joao.13');
      await e.call('contact', { message: 'msg do joao' }, { token: vtok, ip: freshIp() });
      if (status !== 'active') {
        await e.db.query(`update public.profiles set status = $2, disabled_reason = $3 where id = $1`, [
          victim, status, status === 'disabled' ? 'admin' : null,
        ]);
      }
      const atok = await e.tokenFor('chefe', ADMIN_PW);
      const r = await e.call('admin', { action: 'delete_user', userId: victim }, { token: atok });
      assert.deepEqual(r.json, { ok: true, data: null });
      assert.deepEqual(await exists(e, victim), gone);
      const ev = await rows(e.db, `select actor_id, target_id from public.audit_log where event = 'account_delete'`);
      assert.deepEqual(ev, [{ actor_id: adm, target_id: victim }]);
      // O token antigo da vítima morreu junto.
      const after = await e.call('contact', { action: 'my_messages' }, { token: vtok });
      assert.equal(after.json.ok, false);
    });
  }

  it('não exclui admin; não-admin não pode chamar; id inválido/inexistente => invalid_input', async () => {
    const e = await setupEdge();
    const adm = await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const other = await e.seedUser('vice', { role: 'admin', password: ADMIN_PW });
    const ana = await e.seedUser('ana');
    const atok = await e.tokenFor('chefe', ADMIN_PW);
    for (const id of [adm, other]) {
      const r = await e.call('admin', { action: 'delete_user', userId: id }, { token: atok });
      assert.equal(r.json.error.code, 'forbidden');
    }
    const bad = await e.call('admin', { action: 'delete_user', userId: 'nao-e-uuid' }, { token: atok });
    assert.equal(bad.json.error.code, 'invalid_input');
    const none = await e.call('admin', { action: 'delete_user', userId: '00000000-0000-0000-0000-000000000000' }, { token: atok });
    assert.equal(none.json.error.code, 'invalid_input');

    await e.seedUser('bruno');
    const btok = await e.tokenFor('bruno');
    const r = await e.call('admin', { action: 'delete_user', userId: ana }, { token: btok });
    assert.equal(r.json.error.code, 'forbidden');
    assert.equal((await exists(e, ana)).user, 1);
    assert.equal(await e.auditCount('account_delete'), 0);
  });

  it('admin com senha provisória ainda não pode excluir', async () => {
    const e = await setupEdge();
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW, mustChange: true });
    const ana = await e.seedUser('ana');
    const atok = await e.tokenFor('chefe', ADMIN_PW);
    const r = await e.call('admin', { action: 'delete_user', userId: ana }, { token: atok });
    assert.equal(r.json.error.code, 'must_change_password');
    assert.equal((await exists(e, ana)).user, 1);
  });

  it('rotina diária: pendente com mais de 30 dias é excluído (audit só com o id); o resto fica', async () => {
    const db = await createDb();
    const old = await createUser(db, 'velho', { status: 'pending', createdAt: new Date(Date.now() - 31 * 864e5).toISOString() });
    const fresh = await createUser(db, 'novo', { status: 'pending', createdAt: new Date(Date.now() - 29 * 864e5).toISOString() });
    const activeOld = await createUser(db, 'ativo', { status: 'active', createdAt: new Date(Date.now() - 400 * 864e5).toISOString() });
    const disabledOld = await createUser(db, 'parado', { status: 'disabled', disabledReason: 'admin', createdAt: new Date(Date.now() - 400 * 864e5).toISOString() });
    await db.query(`insert into public.admin_messages (sender_id, message) values ($1, 'oi')`, [old]);
    const [{ n }] = await rows(db, 'select public.job_purge_stale_pending() as n');
    assert.equal(n, 1);
    const left = (await rows(db, 'select id from auth.users order by id')).map((r) => r.id).sort();
    assert.deepEqual(left, [fresh, activeOld, disabledOld].sort());
    assert.deepEqual(await rows(db, `select count(*)::int as n from public.admin_messages`), [{ n: 0 }]);
    assert.deepEqual(await rows(db, `select event, actor_id, target_id, ip_hash from public.audit_log`), [
      { event: 'account_delete', actor_id: null, target_id: old, ip_hash: null },
    ]);
  });
});

// ---------------------------------------------------------------------------
describe('QA-06 · bloqueio não tranca o admin para fora', () => {
  it('admin: 5 falhas de UM IP bloqueiam só esse IP; de outro IP a senha certa entra', async () => {
    const e = await setupEdge();
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const attacker = '203.0.113.66';
    let last;
    for (let i = 0; i < 5; i += 1) last = await e.call('login', { username: 'chefe', password: WRONG }, { ip: attacker });
    assert.equal(last?.json.error.code, 'locked');
    const fromAttacker = await e.call('login', { username: 'CHEFE ', password: ADMIN_PW }, { ip: attacker });
    assert.equal(fromAttacker.json.error.code, 'locked');
    const fromAdmin = await e.call('login', { username: 'chefe', password: ADMIN_PW }, { ip: '198.51.100.10' });
    assert.equal(fromAdmin.json.ok, true, JSON.stringify(fromAdmin.json));
    assert.equal(await e.auditCount('lockout'), 1); // o painel continua vendo o ataque
  });

  it('usuário comum: o bloqueio continua por username (qualquer IP)', async () => {
    const e = await setupEdge();
    await e.seedUser('ana');
    for (let i = 0; i < 5; i += 1) await e.call('login', { username: 'ana', password: WRONG }, { ip: freshIp() });
    const r = await e.call('login', { username: 'ana', password: STRONG }, { ip: freshIp() });
    assert.equal(r.json.error.code, 'locked');
  });

  it('admin: o limite de 20 falhas por IP também vale', async () => {
    const e = await setupEdge();
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const ip = '203.0.113.90';
    for (let i = 0; i < 20; i += 1) await e.call('login', { username: `outro${i}`, password: WRONG }, { ip });
    const r = await e.call('login', { username: 'chefe', password: ADMIN_PW }, { ip });
    assert.equal(r.json.error.code, 'locked');
  });

  it('admin: teto de 50 falhas em 15 min somando todos os IPs (força bruta distribuída)', async () => {
    const e = await setupEdge();
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    for (let i = 0; i < 50; i += 1) {
      // 10 IPs x 5 falhas: cada par username+IP bloqueia, e o total chega a 50.
      await e.call('login', { username: 'chefe', password: WRONG }, { ip: `203.0.113.${100 + Math.floor(i / 5)}` });
    }
    const r = await e.call('login', { username: 'chefe', password: ADMIN_PW }, { ip: '198.51.100.250' });
    assert.equal(r.json.error.code, 'locked');
  });

  it('sucesso do admin limpa o par username+IP', async () => {
    const e = await setupEdge();
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const ip = '203.0.113.91';
    for (let i = 0; i < 4; i += 1) await e.call('login', { username: 'chefe', password: WRONG }, { ip });
    assert.equal((await e.call('login', { username: 'chefe', password: ADMIN_PW }, { ip })).json.ok, true);
    assert.deepEqual(await rows(e.db, `select count(*)::int as n from public.login_attempts where kind = 'user_ip'`), [{ n: 0 }]);
  });
});

// ---------------------------------------------------------------------------
describe('QA-01 · CAPTCHA preparado e DESLIGADO por padrão', () => {
  it('config.toml: sign_in_sign_ups <= 10 a cada 5 min', () => {
    const toml = readFileSync(join(supabaseDir, 'config.toml'), 'utf8');
    const m = /^sign_in_sign_ups\s*=\s*(\d+)/m.exec(toml);
    assert.ok(m && Number(m[1]) <= 10, m?.[0]);
  });

  it('desligado: captchaToken é ignorado (não vai ao GoTrue) e o Turnstile nunca é chamado', async () => {
    const e = await setupEdge();
    await e.seedUser('ana');
    const r = await e.call('login', { username: 'ana', password: STRONG, captchaToken: 'qualquer' });
    assert.equal(r.json.ok, true);
    assert.equal(e.fake.state.grants[0].body.gotrue_meta_security, undefined);
    const reg = await e.call('register', regBody('bia'), { ip: freshIp() });
    assert.equal(reg.json.ok, true);
    assert.equal(e.fake.state.turnstile.length, 0);
  });

  it('ligado: login exige o token e o repassa em gotrue_meta_security.captcha_token', async () => {
    const e = await setupEdge({ env: { CAPTCHA_ENABLED: 'true', CAPTCHA_SECRET: 'segredo-de-teste' } });
    e.fake.state.captchaRequired = true;
    await e.seedUser('ana');
    const missing = await e.call('login', { username: 'ana', password: STRONG });
    assert.equal(missing.json.error.code, 'invalid_input');
    assert.equal(e.fake.state.grants.length, 0);

    const ok = await e.call('login', { username: 'ana', password: STRONG, captchaToken: 'ok-123' });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    assert.deepEqual(e.fake.state.grants[0].body.gotrue_meta_security, { captcha_token: 'ok-123' });

    // Token recusado pelo GoTrue: mensagem de CAPTCHA, e NÃO conta como senha errada.
    const bad = await e.call('login', { username: 'ana', password: WRONG, captchaToken: 'ruim' });
    assert.equal(bad.json.error.code, 'invalid_input');
    assert.match(bad.json.error.message, /robô/);
    assert.deepEqual(await rows(e.db, 'select count(*)::int as n from public.login_attempts'), [{ n: 0 }]);
  });

  it('ligado: register confere o token no Turnstile (sem mandar o IP do usuário)', async () => {
    const e = await setupEdge({ env: { CAPTCHA_ENABLED: 'true', CAPTCHA_SECRET: 'segredo-de-teste' } });
    const missing = await e.call('register', regBody('bia'), { ip: freshIp() });
    assert.equal(missing.json.error.code, 'invalid_input');
    const bad = await e.call('register', { ...regBody('bia'), captchaToken: 'ruim' }, { ip: freshIp() });
    assert.equal(bad.json.error.code, 'invalid_input');
    const ok = await e.call('register', { ...regBody('bia'), captchaToken: 'ok-9' }, { ip: freshIp() });
    assert.deepEqual(ok.json, { ok: true, data: { status: 'pending' } });
    const last = e.fake.state.turnstile.at(-1);
    assert.equal(last?.get('secret'), 'segredo-de-teste');
    assert.equal(last?.get('response'), 'ok-9');
    assert.equal(last?.has('remoteip'), false);
  });

  it('ligado: confirmar a senha de quem já está logado (troca de senha) não exige CAPTCHA', async () => {
    const e = await setupEdge({ env: { CAPTCHA_ENABLED: 'true', CAPTCHA_SECRET: 'segredo-de-teste' } });
    e.fake.state.captchaRequired = true;
    await e.seedUser('ana');
    const login = await e.call('login', { username: 'ana', password: STRONG, captchaToken: 'ok-1' });
    const tok = login.json.data.session.access_token;
    const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: NEW_PW }, { token: tok });
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    // A credencial de serviço (JWT legada no Bearer, ou secret key nova só no apikey).
    assert.equal(e.fake.state.grants.at(-1)?.role, 'service_role');
  });

  it('ligado sem CAPTCHA_SECRET: register falha fechado (internal), sem criar conta', async () => {
    const e = await setupEdge({ env: { CAPTCHA_ENABLED: 'true' } });
    const r = await e.call('register', { ...regBody('bia'), captchaToken: 'ok-1' }, { ip: freshIp() });
    assert.equal(r.json.error.code, 'internal');
    assert.deepEqual(await rows(e.db, `select count(*)::int as n from public.profiles where username = 'bia'`), [{ n: 0 }]);
  });
});

// ---------------------------------------------------------------------------
describe('QA-10 · exemplo de produção sem localhost no CORS', () => {
  /** @param {string} f */
  const origins = (f) => {
    const text = readFileSync(join(supabaseDir, 'functions', f), 'utf8');
    const m = /^ALLOWED_ORIGINS=(.*)$/m.exec(text);
    return (m?.[1] ?? '').trim().split(',').map((s) => s.trim()).filter(Boolean);
  };

  it('functions/.env.example (produção): só https, nada de localhost/127.0.0.1', () => {
    const list = origins('.env.example');
    assert.ok(list.length > 0);
    for (const o of list) {
      assert.match(o, /^https:\/\//, o);
      assert.doesNotMatch(o, /localhost|127\.0\.0\.1|\[::1\]/, o);
    }
  });

  it('functions/dev.env.example (desenvolvimento): localhost fica só aqui', () => {
    assert.deepEqual(origins('dev.env.example'), ['http://localhost:5173']);
  });
});