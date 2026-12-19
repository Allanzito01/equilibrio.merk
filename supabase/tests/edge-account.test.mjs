// @ts-check
// Edge Function account: trocar senha, exportar, excluir (Política itens 6 e 7).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rows, HASH_A } from './support/db.mjs';
import { setupEdge, STRONG, ADMIN_PW } from './support/edge.mjs';

const NEW_PW = 'Nova-Senha-Muito-Boa-77';

describe('account: change_password', () => {
  it('troca, encerra as OUTRAS sessões, mantém a atual e limpa must_change_password', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('dani', { mustChange: true });
    const other = await e.tokenFor('dani');
    const current = await e.tokenFor('dani');
    const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword: NEW_PW }, { token: current });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.equal((await e.call('contact', { action: 'my_messages' }, { token: current })).json.ok, true, 'sessão atual segue');
    assert.equal((await e.call('contact', { action: 'my_messages' }, { token: other })).json.error.code, 'forbidden', 'outra caiu');
    assert.equal((await rows(e.db, 'select count(*)::int n from auth.sessions where user_id = $1', [id]))[0].n, 1);
    const [p] = await rows(e.db, 'select must_change_password from public.profiles where id = $1', [id]);
    assert.equal(p.must_change_password, false);
    assert.equal((await e.call('login', { username: 'dani', password: NEW_PW })).json.ok, true);
    assert.equal((await e.call('login', { username: 'dani', password: STRONG })).json.error.code, 'invalid_credentials');
    assert.equal(await e.auditCount('password_change'), 1);
  });

  it('senha atual errada conta para o bloqueio (5 => locked)', async () => {
    const e = await setupEdge();
    await e.seedUser('edu');
    const t = await e.tokenFor('edu');
    for (let i = 1; i <= 4; i++) {
      const r = await e.call('account', { action: 'change_password', currentPassword: `errada-${i}-zz`, newPassword: NEW_PW }, { token: t });
      assert.equal(r.json.error.code, 'invalid_credentials');
    }
    const r = await e.call('account', { action: 'change_password', currentPassword: 'errada-5-zz', newPassword: NEW_PW }, { token: t });
    assert.equal(r.json.error.code, 'locked');
  });

  it('nova senha fraca, igual à atual ou admin < 14 => weak_password', async () => {
    const e = await setupEdge();
    await e.seedUser('fabi');
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const t = await e.tokenFor('fabi');
    for (const newPassword of ['curta1!', 'senhasenha', STRONG]) {
      const r = await e.call('account', { action: 'change_password', currentPassword: STRONG, newPassword }, { token: t });
      assert.equal(r.json.error.code, 'weak_password', newPassword);
    }
    const ta = await e.tokenFor('chefe', ADMIN_PW);
    const r = await e.call('account', { action: 'change_password', currentPassword: ADMIN_PW, newPassword: 'Treze-Chars1' }, { token: ta });
    assert.equal(r.json.error.code, 'weak_password');
    assert.match(r.json.error.message, /14/);
  });
});

describe('account: export', () => {
  it('JSON com conta, mensagens e eventos — sem segredos', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('gabi');
    await e.db.query(`insert into public.admin_messages (sender_id, message, ip_hash) values ($1, 'minha dúvida', $2)`, [id, HASH_A]);
    const t = await e.tokenFor('gabi');
    const r = await e.call('account', { action: 'export' }, { token: t });
    const d = r.json.data;
    assert.equal(d.format, 'equilibrio.merk/export');
    assert.equal(d.account.username, 'gabi');
    assert.equal(d.messages[0].message, 'minha dúvida');
    assert.ok(d.securityEvents.some((/** @type {any} */ x) => x.event === 'login_ok'));
    const s = JSON.stringify(d);
    for (const secret of ['fakehash', HASH_A, 'ip_hash', 'encrypted_password', STRONG]) assert.ok(!s.includes(secret), secret);
    assert.equal(await e.auditCount('data_export'), 1);
  });

  it('com senha provisória, só a troca de senha é permitida', async () => {
    const e = await setupEdge();
    await e.seedUser('hugo', { mustChange: true });
    const t = await e.tokenFor('hugo');
    for (const body of [{ action: 'export' }, { action: 'delete', password: STRONG }]) {
      assert.equal((await e.call('account', body, { token: t })).json.error.code, 'must_change_password');
    }
  });
});

describe('account: delete', () => {
  it('apaga conta, profile, mensagens e sessões; audit fica só com ids pseudônimos e ip_hash', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('ines');
    await e.db.query(`insert into public.admin_messages (sender_id, message) values ($1, 'tchau')`, [id]);
    const t = await e.tokenFor('ines');
    const r = await e.call('account', { action: 'delete', password: STRONG }, { token: t });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.deepEqual(await rows(e.db, 'select 1 from auth.users where id = $1', [id]), []);
    assert.deepEqual(await rows(e.db, 'select 1 from public.profiles where id = $1', [id]), []);
    assert.deepEqual(await rows(e.db, 'select 1 from public.admin_messages where sender_id = $1', [id]), []);
    assert.deepEqual(await rows(e.db, 'select 1 from auth.sessions where user_id = $1', [id]), []);
    const [ev] = await rows(e.db, `select actor_id, target_id, ip_hash from public.audit_log where event = 'account_delete'`);
    assert.equal(ev.target_id, id);
    assert.match(ev.ip_hash, /^[0-9a-f]{64}$/);
    const left = await rows(e.db, `select count(*)::int n from public.audit_log where target_id = $1`, [id]);
    assert.ok(left[0].n >= 1, 'eventos de segurança ficam (até 6 meses)');
    assert.equal((await e.call('contact', { action: 'my_messages' }, { token: t })).json.error.code, 'forbidden');
    assert.equal((await e.call('login', { username: 'ines', password: STRONG })).json.error.code, 'invalid_credentials');
  });

  it('senha errada não exclui; sem senha => invalid_input; admin não se exclui por aqui', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('joao');
    await e.seedUser('chefe', { role: 'admin', password: ADMIN_PW });
    const t = await e.tokenFor('joao');
    assert.equal((await e.call('account', { action: 'delete', password: 'nao-e-essa-1' }, { token: t })).json.error.code, 'invalid_credentials');
    assert.equal((await rows(e.db, 'select 1 from auth.users where id = $1', [id])).length, 1);
    assert.equal((await e.call('account', { action: 'delete' }, { token: t })).json.error.code, 'invalid_input');
    const ta = await e.tokenFor('chefe', ADMIN_PW);
    assert.equal((await e.call('account', { action: 'delete', password: ADMIN_PW }, { token: ta })).json.error.code, 'forbidden');
  });

  it('conta desativada depois do login não usa a sessão restante', async () => {
    const e = await setupEdge();
    const id = await e.seedUser('kaka');
    const t = await e.tokenFor('kaka');
    await e.db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [id]);
    assert.equal((await e.call('account', { action: 'export' }, { token: t })).json.error.code, 'account_disabled');
  });

  it('sem login => forbidden; ação desconhecida => invalid_input', async () => {
    const e = await setupEdge();
    await e.seedUser('lia');
    assert.equal((await e.call('account', { action: 'export' })).json.error.code, 'forbidden');
    const t = await e.tokenFor('lia');
    assert.equal((await e.call('account', { action: 'nada' }, { token: t })).json.error.code, 'invalid_input');
  });
});
