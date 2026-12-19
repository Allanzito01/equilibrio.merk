// @ts-check
// Quem lê o quê: usuário x usuário, pending/disabled, anônimo e admin.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, createUser, rows, asUser, asAnon, asService, HASH_A } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const u = {};

await (async () => {
  db = await createDb();
  u.a = await createUser(db, 'usuario.a', { status: 'active' });
  u.b = await createUser(db, 'usuario.b', { status: 'active' });
  u.pending = await createUser(db, 'pendente', { status: 'pending' });
  u.disabled = await createUser(db, 'desativado', { status: 'disabled', disabledReason: 'admin' });
  u.admin = await createUser(db, 'admin', { role: 'admin', status: 'active' });
  u.adminOff = await createUser(db, 'admin.off', { role: 'admin', status: 'disabled', disabledReason: 'admin' });

  await db.query(
    `insert into public.audit_log (event, actor_id, target_id, ip_hash) values
       ('login_ok', $1, $1, $3), ('login_fail', null, $2, $3)`,
    [u.a, u.admin, HASH_A],
  );
  await db.query(
    `insert into public.admin_messages (sender_id, message) values ($1, 'msg do A'), ($2, 'msg do B')`,
    [u.a, u.b],
  );
  await db.query(`insert into public.admin_messages (nickname, message) values ('visitante', 'msg anônima')`);
})();

describe('profiles', () => {
  it('usuário A lê só o próprio profile (não vê o de B)', async () => {
    const r = await asUser(db, u.a, (d) => rows(d, 'select username from public.profiles'));
    assert.deepEqual(r, [{ username: 'usuario.a' }]);
    const b = await asUser(db, u.a, (d) => rows(d, 'select * from public.profiles where id = $1', [u.b]));
    assert.deepEqual(b, []);
  });

  it('pending e disabled leem o próprio profile (para o front ver o status e sair)', async () => {
    for (const id of [u.pending, u.disabled]) {
      const r = await asUser(db, id, (d) => rows(d, 'select status from public.profiles'));
      assert.equal(r.length, 1);
      assert.notEqual(r[0].status, 'active');
    }
  });

  it('usuário comum não altera o próprio role/status/must_change_password', async () => {
    for (const set of [`role = 'admin'`, `status = 'active'`, 'must_change_password = false', `disabled_reason = null`]) {
      await assert.rejects(
        asUser(db, u.pending, (d) => d.query(`update public.profiles set ${set} where id = $1`, [u.pending])),
        /permission denied/,
        set,
      );
    }
    const [p] = await rows(db, 'select role, status from public.profiles where id = $1', [u.pending]);
    assert.deepEqual(p, { role: 'user', status: 'pending' });
  });

  it('usuário não insere nem apaga profiles', async () => {
    await assert.rejects(
      asUser(db, u.a, (d) => d.query(`insert into public.profiles (id, username) values (gen_random_uuid(), 'novo')`)),
      /permission denied/,
    );
    await assert.rejects(
      asUser(db, u.a, (d) => d.query('delete from public.profiles where id = $1', [u.a])),
      /permission denied/,
    );
  });

  it('defesa em profundidade: mesmo com GRANT+política indevidos, o trigger barra a escrita', async () => {
    await db.exec(`
      grant update on public.profiles to authenticated;
      create policy oops on public.profiles for update to authenticated using (true) with check (true);
    `);
    try {
      await assert.rejects(
        asUser(db, u.a, (d) => d.query(`update public.profiles set role = 'admin' where id = $1`, [u.a])),
        /alteração direta não permitida/,
      );
    } finally {
      await db.exec(`drop policy oops on public.profiles; revoke update on public.profiles from authenticated;`);
    }
    const [p] = await rows(db, 'select role from public.profiles where id = $1', [u.a]);
    assert.equal(p.role, 'user');
  });

  it('admin ativo lê todos os profiles; admin desativado só o próprio', async () => {
    const all = await asUser(db, u.admin, (d) => rows(d, 'select id from public.profiles'));
    assert.equal(all.length, 6);
    const off = await asUser(db, u.adminOff, (d) => rows(d, 'select id from public.profiles'));
    assert.deepEqual(off.map((r) => r.id), [u.adminOff]);
  });
});

describe('is_active_user() / is_admin()', () => {
  /** @param {string} id */
  const flags = (id) =>
    asUser(db, id, async (d) => (await rows(d, 'select public.is_active_user() as active, public.is_admin() as admin'))[0]);

  it('active passa; pending e disabled NÃO passam', async () => {
    assert.deepEqual(await flags(u.a), { active: true, admin: false });
    assert.deepEqual(await flags(u.pending), { active: false, admin: false });
    assert.deepEqual(await flags(u.disabled), { active: false, admin: false });
  });

  it('is_admin só para admin com status active', async () => {
    assert.deepEqual(await flags(u.admin), { active: true, admin: true });
    assert.deepEqual(await flags(u.adminOff), { active: false, admin: false });
  });

  it('JWT de usuário inexistente não passa', async () => {
    assert.deepEqual(await flags('00000000-0000-0000-0000-000000000000'), { active: false, admin: false });
  });

  it('desativar na hora corta o acesso mesmo com token ainda válido', async () => {
    const id = await createUser(db, 'corte.imediato', { status: 'active' });
    assert.equal((await flags(id)).active, true);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [id]);
    assert.equal((await flags(id)).active, false);
    await db.query('delete from auth.users where id = $1', [id]);
  });
});

describe('anônimo não lê nada', () => {
  for (const table of ['profiles', 'audit_log', 'login_attempts', 'admin_messages']) {
    it(`anon: select em ${table} é negado`, async () => {
      await assert.rejects(asAnon(db, (d) => d.query(`select * from public.${table}`)), /permission denied/);
    });
  }

  it('anon não executa as funções auxiliares nem as de login/rotina', async () => {
    for (const fn of [
      'public.is_active_user()',
      'public.is_admin()',
      `public.login_lock_status('x', null)`,
      'public.job_disable_inactive()',
      'public.job_purge_audit()',
    ]) {
      await assert.rejects(asAnon(db, (d) => d.query(`select ${fn}`)), /permission denied/, fn);
    }
  });

  it('anon não escreve em admin_messages diretamente (só via Edge Function)', async () => {
    await assert.rejects(
      asAnon(db, (d) => d.query(`insert into public.admin_messages (message) values ('oi')`)),
      /permission denied/,
    );
  });
});

describe('audit_log', () => {
  it('admin ativo lê o histórico', async () => {
    const r = await asUser(db, u.admin, (d) => rows(d, 'select event from public.audit_log order by id'));
    assert.deepEqual(r.map((x) => x.event), ['login_ok', 'login_fail']);
  });

  it('usuário comum e admin desativado não leem nada (nem os próprios eventos)', async () => {
    for (const id of [u.a, u.adminOff]) {
      assert.deepEqual(await asUser(db, id, (d) => rows(d, 'select * from public.audit_log')), []);
    }
  });

  it('cliente não insere eventos', async () => {
    await assert.rejects(
      asUser(db, u.admin, (d) => d.query(`insert into public.audit_log (event) values ('login_ok')`)),
      /permission denied/,
    );
  });

  it('é imutável (nem o service_role altera) e o servidor insere', async () => {
    await asService(db, (d) => d.query(`insert into public.audit_log (event, target_id) values ('register', $1)`, [u.b]));
    await assert.rejects(
      asService(db, (d) => d.query(`update public.audit_log set event = 'login_ok'`)),
      /somente-inclusão/,
    );
    await assert.rejects(db.query(`update public.audit_log set ip_hash = null`), /somente-inclusão/);
  });

  it('valida evento e formato do ip_hash', async () => {
    await assert.rejects(db.query(`insert into public.audit_log (event) values ('hack')`), /audit_log_event_check/);
    await assert.rejects(
      db.query(`insert into public.audit_log (event, ip_hash) values ('login_ok', '10.0.0.1')`),
      /audit_log_ip_hash_format/,
    );
  });

  it('excluir a conta mantém o evento só com ids pseudônimos e ip_hash (sem username)', async () => {
    const id = await createUser(db, 'excluido', { status: 'active' });
    await db.query(
      `insert into public.audit_log (event, actor_id, target_id, ip_hash) values ('account_delete', $1, $1, $2)`,
      [id, HASH_A],
    );
    await db.query('delete from auth.users where id = $1', [id]);
    const [ev] = await rows(db, `select * from public.audit_log where target_id = $1`, [id]);
    assert.equal(ev.event, 'account_delete');
    assert.equal(ev.ip_hash, HASH_A);
    assert.deepEqual(await rows(db, `select 1 from public.profiles where id = $1`, [id]), []);
    const cols = await rows(
      db,
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'audit_log'`,
    );
    assert.ok(!cols.some((c) => /user(name)?$|email|^ip$/.test(c.column_name)));
  });
});

describe('admin_messages', () => {
  it('usuário logado lê só as próprias mensagens', async () => {
    const r = await asUser(db, u.a, (d) => rows(d, 'select message from public.admin_messages'));
    assert.deepEqual(r, [{ message: 'msg do A' }]);
  });

  it('admin ativo lê todas (inclusive anônimas); admin desativado não', async () => {
    const r = await asUser(db, u.admin, (d) => rows(d, 'select message from public.admin_messages order by message'));
    assert.deepEqual(r.map((x) => x.message), ['msg anônima', 'msg do A', 'msg do B']);
    assert.deepEqual(await asUser(db, u.adminOff, (d) => rows(d, 'select * from public.admin_messages')), []);
  });

  it('cliente não insere nem responde diretamente', async () => {
    await assert.rejects(
      asUser(db, u.a, (d) => d.query(`insert into public.admin_messages (sender_id, message) values ($1, 'x')`, [u.a])),
      /permission denied/,
    );
    await assert.rejects(
      asUser(db, u.admin, (d) => d.query(`update public.admin_messages set reply = 'ok'`)),
      /permission denied/,
    );
  });

  it('limita o texto a 2000 caracteres e recusa mensagem vazia', async () => {
    await assert.rejects(
      db.query(`insert into public.admin_messages (message) values ($1)`, ['x'.repeat(2001)]),
      /admin_messages_message_len/,
    );
    await assert.rejects(db.query(`insert into public.admin_messages (message) values ('   ')`), /admin_messages_message_len/);
    await db.query(`insert into public.admin_messages (message) values ($1)`, ['x'.repeat(2000)]);
  });

  it('excluir a conta apaga as mensagens dela', async () => {
    const id = await createUser(db, 'remetente', { status: 'active' });
    await db.query(`insert into public.admin_messages (sender_id, message) values ($1, 'tchau')`, [id]);
    await db.query('delete from auth.users where id = $1', [id]);
    assert.deepEqual(await rows(db, `select 1 from public.admin_messages where message = 'tchau'`), []);
  });
});

describe('admin_revoke_sessions', () => {
  it('service_role derruba todas as sessões (e refresh tokens) de um usuário', async () => {
    await db.query(`insert into auth.sessions (user_id) values ($1), ($1), ($2)`, [u.b, u.a]);
    await db.query(`insert into auth.refresh_tokens (token, user_id, session_id) select 't', user_id::text, id from auth.sessions`);
    const [r] = await asService(db, (d) => rows(d, 'select public.admin_revoke_sessions($1) as n', [u.b]));
    assert.equal(r.n, 2);
    assert.deepEqual(await rows(db, 'select 1 from auth.sessions where user_id = $1', [u.b]), []);
    assert.deepEqual(await rows(db, `select 1 from auth.refresh_tokens where user_id = $1`, [u.b]), []);
    assert.equal((await rows(db, 'select 1 from auth.sessions where user_id = $1', [u.a])).length, 1);
  });

  it('usuário comum e admin (via cliente) não chamam', async () => {
    for (const id of [u.a, u.admin]) {
      await assert.rejects(
        asUser(db, id, (d) => d.query('select public.admin_revoke_sessions($1)', [u.b])),
        /permission denied/,
      );
    }
  });
});
