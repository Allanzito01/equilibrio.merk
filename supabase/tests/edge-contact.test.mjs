// @ts-check
// Edge Function contact.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rows } from './support/db.mjs';
import { setupEdge } from './support/edge.mjs';
import { CONTACT_IP_LIMIT, CONTACT_USER_LIMIT } from '../functions/_shared/handlers/contact.js';

const e = await setupEdge();
await e.seedUser('maria');
const token = await e.tokenFor('maria');
/**
 * Zera o teto global das ANÔNIMAS (5 a cada 10 min, QA-14). Estes testes mandam
 * várias anônimas na mesma instância para testar OUTRAS regras; o teto global
 * tem testes próprios em edge-qa-fixes.test.mjs.
 */
const resetAnonGlobal = () => e.db.query(`delete from public.rate_limits where bucket = 'contact_anon_global'`);

describe('contact', () => {
  it('anônimo envia (com apelido opcional); texto é limpo', async () => {
    const r = await e.call('contact', { nickname: ' Zé ', message: ' Olá\u0000, admin!\u202e ', website: '' }, { ip: '100.70.0.1' });
    assert.deepEqual(r.json, { ok: true, data: null });
    const [m] = await rows(e.db, `select sender_id, nickname, message, ip_hash from public.admin_messages order by created_at desc limit 1`);
    assert.equal(m.sender_id, null);
    assert.equal(m.nickname, 'Zé');
    assert.equal(m.message, 'Olá, admin!');
    assert.match(m.ip_hash, /^[0-9a-f]{64}$/);
  });

  it('logado: a mensagem fica ligada à conta e aparece em my_messages', async () => {
    await e.call('contact', { message: 'Sou a Maria', website: '' }, { token, ip: '100.70.0.2' });
    const r = await e.call('contact', { action: 'my_messages' }, { token });
    assert.equal(r.json.data.length, 1);
    assert.deepEqual(Object.keys(r.json.data[0]).sort(), ['createdAt', 'id', 'message', 'nickname', 'repliedAt', 'reply', 'status']);
    assert.equal(r.json.data[0].message, 'Sou a Maria');
  });

  it('my_messages exige login', async () => {
    assert.equal((await e.call('contact', { action: 'my_messages' })).json.error.code, 'forbidden');
  });

  it('honeypot: finge sucesso e não grava', async () => {
    const before = (await rows(e.db, 'select count(*)::int n from public.admin_messages'))[0].n;
    const r = await e.call('contact', { message: 'compre já', website: 'x' }, { ip: '100.70.0.3' });
    assert.deepEqual(r.json, { ok: true, data: null });
    assert.equal((await rows(e.db, 'select count(*)::int n from public.admin_messages'))[0].n, before);
  });

  it('validação: vazio, > 2000, apelido > 40, tipo errado, ação estranha => invalid_input', async () => {
    for (const body of [{ message: '   ' }, { message: 'x'.repeat(2001) }, { message: 'oi', nickname: 'n'.repeat(41) }, { message: 5 }, { action: 'hack' }]) {
      const r = await e.call('contact', { website: '', ...body }, { ip: '100.70.0.4' });
      assert.equal(r.json.error.code, 'invalid_input', JSON.stringify(body).slice(0, 40));
    }
  });

  it(`limite por IP: ${CONTACT_IP_LIMIT.max}/hora`, async () => {
    await resetAnonGlobal();
    for (let i = 0; i < CONTACT_IP_LIMIT.max; i++) {
      assert.equal((await e.call('contact', { message: `m${i}`, website: '' }, { ip: '100.70.9.9' })).json.ok, true);
    }
    const r = await e.call('contact', { message: 'mais uma', website: '' }, { ip: '100.70.9.9' });
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'rate_limited');
  });

  it(`limite por usuário: ${CONTACT_USER_LIMIT.max}/dia mesmo trocando de IP`, async () => {
    const e2 = await setupEdge();
    await e2.seedUser('rafa');
    const t = await e2.tokenFor('rafa');
    for (let i = 0; i < CONTACT_USER_LIMIT.max; i++) {
      assert.equal((await e2.call('contact', { message: `m${i}`, website: '' }, { token: t, ip: `100.71.0.${i}` })).json.ok, true);
    }
    const r = await e2.call('contact', { message: 'extra', website: '' }, { token: t, ip: '100.71.1.1' });
    assert.equal(r.json.error.code, 'rate_limited');
  });

  it('o remetente vem do token, nunca do corpo', async () => {
    const other = await e.seedUser('intrusa');
    await resetAnonGlobal();
    const sent = await e.call('contact', { message: 'forjada', website: '', sender_id: other }, { ip: '100.70.0.9' });
    assert.equal(sent.json.ok, true, JSON.stringify(sent.json));
    const [m] = await rows(e.db, `select sender_id from public.admin_messages where message = 'forjada'`);
    assert.equal(m.sender_id, null);
  });
});
