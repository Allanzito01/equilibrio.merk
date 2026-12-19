// @ts-check
// Edge Function admin: papel conferido no servidor; ações do painel.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rows, HASH_A } from './support/db.mjs';
import { setupEdge, STRONG, ADMIN_PW, ANON_KEY } from './support/edge.mjs';
import { fakeJwt } from './support/fake-supabase.mjs';

const e = await setupEdge();
const ids = {
  admin: await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW }),
  user: await e.seedUser('comum'),
  alvo: await e.seedUser('alvo', { status: 'pending' }),
  outroAdmin: await e.seedUser('outro.admin', { role: 'admin', password: ADMIN_PW, status: 'disabled' }),
};
const adminToken = await e.tokenFor('chefe', ADMIN_PW);
const userToken = await e.tokenFor('comum');

describe('admin: escalonamento de privilégio', () => {
  it('usuário comum => forbidden em TODAS as ações (antes de validar o corpo)', async () => {
    for (const action of ['list_users', 'activate', 'deactivate', 'temp_password', 'audit', 'messages', 'reply_message', 'xyz']) {
      const r = await e.call('admin', { action, userId: ids.alvo }, { token: userToken });
      assert.equal(r.status, 403, action);
      assert.equal(r.json.error.code, 'forbidden', action);
    }
    const [p] = await rows(e.db, 'select status from public.profiles where id = $1', [ids.alvo]);
    assert.equal(p.status, 'pending');
  });

  it('sem login (anon key), sem token ou token forjado => forbidden', async () => {
    const forged = fakeJwt({ sub: ids.admin, role: 'authenticated', session_id: '00000000-0000-0000-0000-000000000000' });
    for (const token of [ANON_KEY, null, forged, 'lixo']) {
      const r = await e.call('admin', { action: 'list_users' }, { token });
      assert.equal(r.json.error.code, 'forbidden');
    }
  });

  it('JWT dizendo "admin" não adianta: o papel vem do banco', async () => {
    const forged = fakeJwt({ sub: ids.user, role: 'authenticated', user_role: 'admin', app_metadata: { role: 'admin' } });
    const r = await e.call('admin', { action: 'list_users' }, { token: forged });
    assert.equal(r.json.error.code, 'forbidden');
  });

  it('admin com senha provisória => must_change_password', async () => {
    const e2 = await setupEdge();
    await e2.seedUser('chefe2', { role: 'admin', password: ADMIN_PW, mustChange: true });
    const t = await e2.tokenFor('chefe2', ADMIN_PW);
    const r = await e2.call('admin', { action: 'list_users' }, { token: t });
    assert.equal(r.json.error.code, 'must_change_password');
  });
});

describe('admin: ações', () => {
  it('list_users no formato do contrato (sem dados de listas)', async () => {
    const r = await e.call('admin', { action: 'list_users' }, { token: adminToken });
    assert.equal(r.json.ok, true);
    const alvo = r.json.data.find((/** @type {any} */ u) => u.id === ids.alvo);
    assert.deepEqual(Object.keys(alvo).sort(), ['createdAt', 'disabledReason', 'id', 'lastSeenAt', 'role', 'status', 'username']);
    assert.equal(alvo.status, 'pending');
    assert.equal(r.json.data.length, 4);
  });

  it('activate libera o login; é idempotente', async () => {
    let r = await e.call('admin', { action: 'activate', userId: ids.alvo }, { token: adminToken });
    assert.deepEqual(r.json, { ok: true, data: null });
    r = await e.call('admin', { action: 'activate', userId: ids.alvo }, { token: adminToken });
    assert.equal(r.json.ok, true);
    assert.equal(await e.auditCount('activate'), 1);
    assert.equal((await e.call('login', { username: 'alvo', password: STRONG })).json.ok, true);
  });

  it('deactivate derruba TODAS as sessões na hora (token antigo para de funcionar)', async () => {
    const t1 = await e.tokenFor('alvo');
    const t2 = await e.tokenFor('alvo');
    const ok = await e.call('contact', { action: 'my_messages' }, { token: t1 });
    assert.equal(ok.json.ok, true);
    const r = await e.call('admin', { action: 'deactivate', userId: ids.alvo }, { token: adminToken });
    assert.equal(r.json.ok, true);
    assert.deepEqual(await rows(e.db, 'select 1 from auth.sessions where user_id = $1', [ids.alvo]), []);
    for (const t of [t1, t2]) {
      const after = await e.call('contact', { action: 'my_messages' }, { token: t });
      assert.equal(after.json.error.code, 'forbidden');
    }
    const [p] = await rows(e.db, 'select status, disabled_reason from public.profiles where id = $1', [ids.alvo]);
    assert.deepEqual(p, { status: 'disabled', disabled_reason: 'admin' });
    assert.equal((await e.call('login', { username: 'alvo', password: STRONG })).json.error.code, 'account_disabled');
  });

  it('temp_password: forte, exibida uma vez, obriga troca e derruba sessões', async () => {
    await e.call('admin', { action: 'activate', userId: ids.alvo }, { token: adminToken });
    await e.tokenFor('alvo');
    const r = await e.call('admin', { action: 'temp_password', userId: ids.alvo }, { token: adminToken });
    const temp = r.json.data.tempPassword;
    assert.match(temp, /^[a-km-zA-HJ-NP-Z2-9]{4}(-[a-km-zA-HJ-NP-Z2-9]{4}){3}$/);
    assert.deepEqual(await rows(e.db, 'select 1 from auth.sessions where user_id = $1', [ids.alvo]), []);
    assert.equal((await e.call('login', { username: 'alvo', password: STRONG })).json.error.code, 'invalid_credentials');
    const login = await e.call('login', { username: 'alvo', password: temp });
    assert.equal(login.json.data.profile.mustChangePassword, true);
    const again = await e.call('admin', { action: 'temp_password', userId: ids.alvo }, { token: adminToken });
    assert.notEqual(again.json.data.tempPassword, temp);
    const stored = await rows(e.db, `select 1 from public.audit_log where event = 'temp_password' and target_id = $1`, [ids.alvo]);
    assert.equal(stored.length, 2);
  });

  it('contas de admin não são gerenciadas pelo painel (nem a própria)', async () => {
    for (const action of ['activate', 'deactivate', 'temp_password']) {
      for (const userId of [ids.admin, ids.outroAdmin]) {
        const r = await e.call('admin', { action, userId }, { token: adminToken });
        assert.equal(r.json.error.code, 'forbidden', `${action} ${userId}`);
      }
    }
  });

  it('userId inválido/inexistente => invalid_input', async () => {
    for (const userId of ['x', 123, undefined, '00000000-0000-0000-0000-000000000000']) {
      const r = await e.call('admin', { action: 'activate', userId }, { token: adminToken });
      assert.equal(r.json.error.code, 'invalid_input');
    }
  });

  it('audit: mais recentes primeiro, com paginação por before e destaque de conta admin', async () => {
    await e.call('login', { username: 'chefe', password: 'errada-pro-admin' }, { ip: '100.64.0.1' });
    const r = await e.call('admin', { action: 'audit', limit: 3 }, { token: adminToken });
    assert.equal(r.json.data.length, 3);
    const [first] = r.json.data;
    assert.equal(first.event, 'login_fail');
    assert.equal(first.targetIsAdmin, true);
    assert.equal(first.targetUsername, 'chefe');
    assert.equal(typeof first.id, 'string');
    assert.match(first.ipTag, /^[0-9a-f]{8}$/);
    const next = await e.call('admin', { action: 'audit', limit: 3, before: r.json.data[2].id }, { token: adminToken });
    assert.ok(Number(next.json.data[0].id) < Number(r.json.data[2].id));
    for (const bad of [{ limit: 0 }, { limit: 'x' }, { before: 'abc' }, { before: 12 }]) {
      const b = await e.call('admin', { action: 'audit', ...bad }, { token: adminToken });
      assert.equal(b.json.error.code, 'invalid_input', JSON.stringify(bad));
    }
    const big = await e.call('admin', { action: 'audit', limit: 5000 }, { token: adminToken });
    assert.ok(big.json.data.length <= 200);
  });

  it('messages e reply_message', async () => {
    await e.db.query(`insert into public.admin_messages (sender_id, message, ip_hash) values ($1, 'preciso de ajuda', $2)`, [ids.user, HASH_A]);
    await e.db.query(`insert into public.admin_messages (nickname, message) values ('visitante', 'oi')`);
    const r = await e.call('admin', { action: 'messages' }, { token: adminToken });
    assert.equal(r.json.data.length, 2);
    const m = r.json.data.find((/** @type {any} */ x) => x.message === 'preciso de ajuda');
    assert.equal(m.senderUsername, 'comum');
    const rep = await e.call('admin', { action: 'reply_message', messageId: m.id, reply: '  Resolvido!  ' }, { token: adminToken });
    assert.equal(rep.json.ok, true);
    const [row] = await rows(e.db, 'select reply, status, replied_by from public.admin_messages where id = $1', [m.id]);
    assert.deepEqual(row, { reply: 'Resolvido!', status: 'answered', replied_by: ids.admin });
    const mine = await e.call('contact', { action: 'my_messages' }, { token: userToken });
    assert.equal(mine.json.data[0].reply, 'Resolvido!');
    for (const bad of [
      { messageId: 'x', reply: 'a' },
      { messageId: m.id, reply: '' },
      { messageId: m.id, reply: 'x'.repeat(2001) },
      { messageId: '00000000-0000-0000-0000-000000000000', reply: 'a' },
    ]) {
      const b = await e.call('admin', { action: 'reply_message', ...bad }, { token: adminToken });
      assert.equal(b.json.error.code, 'invalid_input');
    }
  });

  it('ação desconhecida => invalid_input', async () => {
    const r = await e.call('admin', { action: 'drop_database' }, { token: adminToken });
    assert.equal(r.json.error.code, 'invalid_input');
  });
});
