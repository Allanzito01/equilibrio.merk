// @ts-check
// Edge Function login: bloqueio, mensagem genérica, enumeração, pending/disabled.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rows } from './support/db.mjs';
import { setupEdge, STRONG } from './support/edge.mjs';
import { LOGIN_MIN_MS } from '../functions/_shared/handlers/login.js';

const e = await setupEdge();
const ids = {
  ana: await e.seedUser('ana.souza'),
  pend: await e.seedUser('pendente', { status: 'pending' }),
  off: await e.seedUser('desligado', { status: 'disabled' }),
  troca: await e.seedUser('troca.senha', { mustChange: true }),
};

describe('login: sucesso', () => {
  it('devolve sessão + profile no formato do contrato e grava last_seen/audit', async () => {
    const before = await e.auditCount('login_ok');
    const r = await e.call('login', { username: '  Ana.Souza ', password: STRONG });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    const { session, profile } = r.json.data;
    assert.deepEqual(Object.keys(session).sort(), ['access_token', 'expires_at', 'refresh_token']);
    assert.equal(typeof session.expires_at, 'number');
    assert.deepEqual(profile, { username: 'ana.souza', role: 'user', status: 'active', mustChangePassword: false });
    const [p] = await rows(e.db, 'select last_seen_at from public.profiles where id = $1', [ids.ana]);
    assert.ok(p.last_seen_at instanceof Date);
    assert.equal(await e.auditCount('login_ok'), before + 1);
  });

  it('senha provisória: entra, mas com mustChangePassword=true', async () => {
    const r = await e.call('login', { username: 'troca.senha', password: STRONG });
    assert.equal(r.json.data.profile.mustChangePassword, true);
  });

  it('cabeçalhos de segurança e CORS só para a origem permitida', async () => {
    const r = await e.call('login', { username: 'ana.souza', password: STRONG });
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('access-control-allow-origin'), 'https://app.equilibrio.example');
  });
});

describe('login: falhas não revelam se o usuário existe', () => {
  it('senha errada e usuário inexistente dão a MESMA resposta', async () => {
    const wrong = await e.call('login', { username: 'ana.souza', password: 'senha-errada-123' }, { ip: '198.51.100.1' });
    const ghost = await e.call('login', { username: 'nao.existe', password: 'senha-errada-123' }, { ip: '198.51.100.2' });
    const badFmt = await e.call('login', { username: '..invalido..', password: 'senha-errada-123' }, { ip: '198.51.100.3' });
    for (const r of [wrong, ghost, badFmt]) {
      assert.equal(r.status, 401);
      assert.deepEqual(r.json, { ok: false, error: { code: 'invalid_credentials', message: 'Usuário ou senha incorretos.' } });
    }
  });

  it('tempo: toda resposta é estendida até o mínimo (inexistente ≈ senha errada ≈ sucesso)', async () => {
    e.sleeps.length = 0;
    await e.call('login', { username: 'ana.souza', password: 'errada-de-novo-1' }, { ip: '198.51.100.4' });
    await e.call('login', { username: 'fantasma', password: 'errada-de-novo-1' }, { ip: '198.51.100.5' });
    await e.call('login', { username: '!!', password: 'errada-de-novo-1' }, { ip: '198.51.100.6' });
    await e.call('login', { username: 'ana.souza', password: STRONG }, { ip: '198.51.100.7' });
    assert.equal(e.sleeps.length, 4, 'todas as respostas passam pelo atraso');
    for (const ms of e.sleeps) assert.ok(ms > 0 && ms <= LOGIN_MIN_MS, `espera ${ms}`);
  });

  it('o atraso também cobre exceções internas', async () => {
    e.sleeps.length = 0;
    e.fake.state.gotrueRateLimited = true;
    try {
      const r = await e.call('login', { username: 'ana.souza', password: STRONG }, { ip: '198.51.100.8' });
      assert.equal(r.json.error.code, 'rate_limited');
    } finally {
      e.fake.state.gotrueRateLimited = false;
    }
    assert.equal(e.sleeps.length, 1);
  });

  it('login_fail no audit leva o target quando a conta existe (painel destaca o admin)', async () => {
    await e.call('login', { username: 'ana.souza', password: 'nao-e-essa-123' }, { ip: '198.51.100.9' });
    const [ev] = await rows(e.db, `select target_id, ip_hash from public.audit_log where event = 'login_fail' order by id desc limit 1`);
    assert.equal(ev.target_id, ids.ana);
    assert.match(ev.ip_hash, /^[0-9a-f]{64}$/);
  });

  it('entrada malformada => invalid_input (sem tocar no GoTrue)', async () => {
    for (const body of [{}, { username: 'a' }, { username: 'ana', password: '' }, { username: 1, password: 'x' }, []]) {
      const r = await e.call('login', body);
      assert.equal(r.json.error.code, 'invalid_input', JSON.stringify(body));
    }
  });
});

describe('login: bloqueio 5 falhas / 15 min', () => {
  it('5ª falha bloqueia; nem a senha certa entra; depois do prazo volta a entrar', async () => {
    const id = await e.seedUser('bruno');
    for (let i = 1; i <= 4; i++) {
      const r = await e.call('login', { username: 'bruno', password: `errada-${i}-xxxx` }, { ip: `192.0.2.${i}` });
      assert.equal(r.json.error.code, 'invalid_credentials', `falha ${i}`);
    }
    const fifth = await e.call('login', { username: 'bruno', password: 'errada-5-xxxx' }, { ip: '192.0.2.5' });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.json.error.code, 'locked');
    const right = await e.call('login', { username: 'BRUNO', password: STRONG }, { ip: '192.0.2.6' });
    assert.equal(right.json.error.code, 'locked', 'senha certa durante o bloqueio');
    const [lock] = await rows(e.db, `select count(*)::int n from public.audit_log where event = 'lockout' and target_id = $1`, [id]);
    assert.equal(lock.n, 1);

    await e.db.query(`update public.login_attempts set locked_until = now() - interval '1 second' where key = 'bruno'`);
    const after = await e.call('login', { username: 'bruno', password: STRONG }, { ip: '192.0.2.7' });
    assert.equal(after.json.ok, true, 'desbloqueado após o prazo');
    assert.deepEqual(await rows(e.db, `select 1 from public.login_attempts where kind = 'username' and key = 'bruno'`), []);
  });

  it('nome inexistente também é bloqueado (bloqueio não revela existência)', async () => {
    let last;
    for (let i = 0; i < 5; i++) last = await e.call('login', { username: 'ninguem.mesmo', password: `x-${i}-yyyyyy` }, { ip: '192.0.2.50' });
    assert.equal(last?.json.error.code, 'locked');
  });

  it('20 falhas do mesmo IP bloqueiam o IP para qualquer usuário', async () => {
    for (let i = 0; i < 20; i++) await e.call('login', { username: `alvo${i}`, password: 'errada-123456' }, { ip: '192.0.2.99' });
    const r = await e.call('login', { username: 'ana.souza', password: STRONG }, { ip: '192.0.2.99' });
    assert.equal(r.json.error.code, 'locked');
    const other = await e.call('login', { username: 'ana.souza', password: STRONG }, { ip: '192.0.2.100' });
    assert.equal(other.json.ok, true);
  });
});

describe('login: pending / disabled só aparecem com a senha certa', () => {
  it('senha errada em conta pending/disabled => invalid_credentials', async () => {
    for (const u of ['pendente', 'desligado']) {
      const r = await e.call('login', { username: u, password: 'nao-e-a-senha-1' }, { ip: '203.0.113.50' });
      assert.equal(r.json.error.code, 'invalid_credentials', u);
    }
  });

  it('com hook ligado: pending_approval / account_disabled e nenhuma sessão sobra', async () => {
    const p = await e.call('login', { username: 'pendente', password: STRONG }, { ip: '203.0.113.51' });
    assert.deepEqual(p.json.error, { code: 'pending_approval', message: 'Cadastro aguardando aprovação do administrador.' });
    const d = await e.call('login', { username: 'desligado', password: STRONG }, { ip: '203.0.113.52' });
    assert.deepEqual(d.json.error, { code: 'account_disabled', message: 'Conta desativada. Fale com o administrador.' });
    const s = await rows(e.db, 'select 1 from auth.sessions where user_id = any($1::uuid[])', [[ids.pend, ids.off]]);
    assert.deepEqual(s, []);
  });

  it('sem hook: o GoTrue entrega a sessão, mas a função derruba e responde igual', async () => {
    const e2 = await setupEdge({ hook: false });
    const pend = await e2.seedUser('pendente2', { status: 'pending' });
    const off = await e2.seedUser('desligado2', { status: 'disabled' });
    assert.equal((await e2.call('login', { username: 'pendente2', password: STRONG })).json.error.code, 'pending_approval');
    assert.equal((await e2.call('login', { username: 'desligado2', password: STRONG })).json.error.code, 'account_disabled');
    assert.deepEqual(await rows(e2.db, 'select 1 from auth.sessions where user_id = any($1::uuid[])', [[pend, off]]), []);
  });
});
