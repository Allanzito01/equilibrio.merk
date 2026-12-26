// @ts-check
// Parte 4 · link compartilhado da lista (migration 0017): share_links, share_sessions,
// share.create/share.cancel na apply_list_ops, share_status, o lado do comprador
// (app_private.apply_shared_ops e as funções de sessão, pelos wrappers public.share_*
// que só service_role executa), marcas do comprador, retenção, exportação e exclusão.
// Contrato: docs/plano-parte-4.md e docs/api.md ("Link compartilhado (Parte 4)").
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createDb, createUser, rows, asUser, asAnon, asService, resetListOpsRate } from './support/db.mjs';

/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const u = {};

await (async () => {
  db = await createDb();
  u.a = await createUser(db, 'dona.a', { status: 'active' });
  u.b = await createUser(db, 'dono.b', { status: 'active' });
  u.admin = await createUser(db, 'admin', { role: 'admin', status: 'active' });
})();

/** sha256 hex (o que a Edge Function manda ao banco). @param {string} s */
const h = (s) => createHash('sha256').update(s).digest('hex');
/** Token de sessão como a Edge Function gera. */
const newToken = () => randomBytes(32).toString('base64url');

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}
/** @param {string} who @param {unknown} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r;
}

/** Zera os limites do comprador (os testes de limite usam chamadas cruas). */
const resetShareRate = () => db.query(`delete from public.rate_limits where bucket like 'share\\_%'`);

/** @param {string} sql @param {any[]} params */
async function svc(sql, params) {
  const [r] = await asService(db, (d) => rows(d, sql, params));
  return r.r;
}
/** share.open. @param {string|null} code @param {string|null} [nickname] */
async function open(code, nickname = null) {
  const token = newToken();
  const r = await svc('select public.share_open($1, $2, $3) as r', [code === null ? null : h(code), h(token), nickname]);
  return { r, token };
}
/** @param {string} token */
async function read(token) {
  await resetShareRate();
  return svc('select public.share_read($1) as r', [h(token)]);
}
/** @param {string} token @param {unknown} ops */
async function ops(token, ops) {
  await resetShareRate();
  return svc('select public.share_ops($1, $2::jsonb) as r', [h(token), JSON.stringify(ops)]);
}
/** @param {string} token */
const leave = (token) => svc('select public.share_leave($1) as r', [h(token)]);

/** Uma lista com sublista e 2 itens; devolve os ids. @param {string} who */
async function newList(who, name = 'Compras') {
  const ids = { list: randomUUID(), section: randomUUID(), rice: randomUUID(), beans: randomUUID() };
  await ok(who, [
    { op: 'list.create', id: ids.list, name, limitCents: 20000 },
    { op: 'section.create', id: ids.section, listId: ids.list, name: 'Grãos' },
    { op: 'item.create', id: ids.rice, listId: ids.list, sectionId: ids.section, name: 'Arroz', quantity: 1, unit: 'un', priceCents: 2500 },
    { op: 'item.create', id: ids.beans, listId: ids.list, name: 'Feijão', quantity: 2, unit: 'un' },
  ]);
  return ids;
}
/** Gera o link. @param {string} who @param {string} listId */
async function share(who, listId) {
  const r = await ok(who, [{ op: 'share.create', id: randomUUID(), listId }]);
  assert.match(r.shareCode, /^[A-Za-z0-9_-]{43}$/);
  return /** @type {string} */ (r.shareCode);
}
/** Lista + link + sessão aberta. @param {string} who @param {string|null} [nickname] */
async function sharedList(who, nickname = 'Ana') {
  const ids = await newList(who);
  const code = await share(who, ids.list);
  const { r, token } = await open(code, nickname);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...ids, code, token };
}
/**
 * Força o link a vencer (o share_guard não deixa mudar a validade: só para o teste).
 * @param {string} listId @param {string} [ago] há quanto tempo venceu
 */
async function expireByTime(listId, ago = '1 day') {
  await db.exec('alter table public.share_links disable trigger share_links_guard');
  await db.query(
    `update public.share_links set created_at = now() - $2::interval - interval '7 days', expires_at = now() - $2::interval
      where list_id = $1 and status = 'active'`,
    [listId, ago],
  );
  await db.exec('alter table public.share_links enable trigger share_links_guard');
}
const EXPIRED = { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.', opIndex: null } };

describe('share.create / share.cancel / share_status (dono)', () => {
  it('gera o código no servidor, devolve UMA vez e o banco guarda só sha256(código)', async () => {
    const ids = await newList(u.a);
    const linkId = randomUUID();
    const r = await ok(u.a, [{ op: 'share.create', id: linkId, listId: ids.list }]);
    assert.deepEqual(Object.keys(r).sort(), ['applied', 'ok', 'shareCode']);
    assert.match(r.shareCode, /^[A-Za-z0-9_-]{43}$/, '32 bytes em base64url = 43 caracteres');
    const [row] = await rows(db, `select encode(token_hash, 'hex') as hash, status, expires_at - created_at as ttl from public.share_links where id = $1`, [linkId]);
    assert.equal(row.hash, h(r.shareCode));
    assert.equal(row.status, 'active');
    assert.equal(row.ttl, '7 days');
    // O código não aparece em nenhuma coluna do banco (só o hash).
    const dump = JSON.stringify(await rows(db, `select to_jsonb(s) as j from public.share_links s`));
    assert.ok(!dump.includes(r.shareCode));
    const status = await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [ids.list]));
    assert.ok(!JSON.stringify(status).includes(r.shareCode));
    assert.equal(status[0].r.status, 'active');
    assert.equal(status[0].r.sessions, 0);
  });

  it('códigos diferentes a cada geração; gerar outro cancela o anterior (1 ativo por lista) e mata as sessões dele', async () => {
    const s = await sharedList(u.a);
    const code2 = await share(u.a, s.list);
    assert.notEqual(code2, s.code);
    const links = await rows(db, `select status, cancelled_at is not null as c from public.share_links where list_id = $1 order by created_at, status`, [s.list]);
    assert.deepEqual(links.map((l) => l.status).sort(), ['active', 'cancelled']);
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.equal((await open(s.code)).r.error.code, 'share_expired');
    assert.equal((await open(code2)).r.ok, true);
  });

  it('share.create vai sozinha no lote; lista na lixeira, inexistente ou de outra conta => not_found', async () => {
    const ids = await newList(u.a);
    const mixed = await apply(u.a, [{ op: 'item.update', id: ids.rice, checked: true }, { op: 'share.create', id: randomUUID(), listId: ids.list }]);
    assert.equal(mixed.error.code, 'invalid_input');
    assert.equal(mixed.error.opIndex, 1);
    const other = await newList(u.b);
    assert.equal((await apply(u.a, [{ op: 'share.create', id: randomUUID(), listId: other.list }])).error.code, 'not_found');
    assert.equal((await apply(u.a, [{ op: 'share.create', id: randomUUID(), listId: randomUUID() }])).error.code, 'not_found');
    await ok(u.a, [{ op: 'list.delete', id: ids.list }]);
    assert.equal((await apply(u.a, [{ op: 'share.create', id: randomUUID(), listId: ids.list }])).error.code, 'not_found');
    assert.equal((await apply(u.a, [{ op: 'share.create', id: randomUUID(), listId: ids.list, extra: 1 }])).error.code, 'invalid_input');
  });

  it('share.cancel: cancela na hora, é idempotente e não mexe no link de outra conta', async () => {
    const s = await sharedList(u.a);
    await ok(u.a, [{ op: 'share.cancel', listId: s.list }]);
    await ok(u.a, [{ op: 'share.cancel', listId: s.list }]);
    assert.deepEqual(await read(s.token), EXPIRED);
    const sb = await sharedList(u.b);
    await ok(u.a, [{ op: 'share.cancel', listId: sb.list }]);
    assert.equal((await read(sb.token)).ok, true, 'o link de B continua valendo');
    const [st] = await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [s.list]));
    assert.equal(st.r.status, 'cancelled');
    assert.ok(st.r.cancelledAt);
    assert.equal(st.r.sessions, 0, 'sessões de link cancelado não contam');
  });

  it('share_status: sessões e apelidos do link ativo; null sem link; só o dono ativo', async () => {
    const s = await sharedList(u.a, 'Ana');
    await open(s.code, null);
    const [st] = await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [s.list]));
    assert.equal(st.r.sessions, 2);
    assert.deepEqual(st.r.devices.map((/** @type {any} */ d) => d.nickname), ['Ana', null]);
    assert.deepEqual(Object.keys(st.r).sort(), ['cancelledAt', 'createdAt', 'devices', 'expiredAt', 'expiresAt', 'id', 'sessions', 'status']);
    const none = await newList(u.a);
    assert.equal((await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [none.list])))[0].r, null);
    assert.equal((await asUser(db, u.b, (d) => rows(d, 'select public.share_status($1) as r', [s.list])))[0].r, null, 'outra conta: nada');
    assert.equal((await asUser(db, u.admin, (d) => rows(d, 'select public.share_status($1) as r', [s.list])))[0].r, null, 'admin: nada');
    await assert.rejects(asUser(db, u.a, (d) => d.query('select public.share_status(null)')), /informe a lista/);
    await assert.rejects(asAnon(db, (d) => d.query('select public.share_status($1)', [s.list])), /permission denied/);
  });

  it('no máximo 20 links por dia por conta (limit_reached); um share.create recusado não conta', async () => {
    const who = await createUser(db, 'muitos.links', { status: 'active' });
    const ids = await newList(who);
    assert.equal((await apply(who, [{ op: 'share.create', id: randomUUID(), listId: randomUUID() }])).error.code, 'not_found');
    for (let i = 0; i < 20; i++) await share(who, ids.list);
    const r = await apply(who, [{ op: 'share.create', id: randomUUID(), listId: ids.list }]);
    assert.deepEqual(r.error, { code: 'limit_reached', message: 'Você já gerou 20 links hoje. Tente de novo amanhã.', opIndex: 0 });
    const [{ n }] = await rows(db, `select count(*)::int as n from public.share_links where owner_id = $1`, [who]);
    assert.equal(n, 20);
  });
});

describe('sessão do comprador (share.open / share.read / share.leave)', () => {
  it('share.read mostra só a lista do link: nome, limite, mercado, sublistas e itens vivos; nada do dono além disso', async () => {
    const market = randomUUID();
    await ok(u.a, [{ op: 'market.create', id: market, name: 'Atacadão' }]);
    const s = await sharedList(u.a);
    await ok(u.a, [{ op: 'list.update', id: s.list, marketId: market }]);
    const gone = randomUUID();
    await ok(u.a, [{ op: 'item.create', id: gone, listId: s.list, name: 'Na lixeira', quantity: 1, unit: 'un' }, { op: 'item.delete', id: gone }]);
    await newList(u.a, 'Outra lista da dona');
    const r = await read(s.token);
    assert.equal(r.ok, true);
    assert.deepEqual(Object.keys(r).sort(), ['expiresAt', 'items', 'list', 'ok', 'sections']);
    assert.deepEqual(r.list, { id: s.list, name: 'Compras', limitCents: 20000, marketName: 'Atacadão' });
    assert.deepEqual(r.sections.map((/** @type {any} */ x) => x.name), ['Grãos']);
    assert.deepEqual(r.items.map((/** @type {any} */ x) => x.name).sort(), ['Arroz', 'Feijão']);
    assert.deepEqual(Object.keys(r.items[0]).sort(), ['checked', 'id', 'name', 'position', 'priceCents', 'quantity', 'sectionId', 'unavailable', 'unit', 'updatedAt']); // unavailable: 0020
    const text = JSON.stringify(r);
    for (const leak of ['owner', 'Outra lista', 'Na lixeira', 'shopper', u.a]) assert.ok(!text.includes(leak), leak);
  });

  it('a 6ª sessão é recusada (share_full); share.leave libera a vaga e mata a própria sessão', async () => {
    const ids = await newList(u.a);
    const code = await share(u.a, ids.list);
    const tokens = [];
    for (let i = 0; i < 5; i++) {
      const o = await open(code, `Aparelho ${i}`);
      assert.equal(o.r.ok, true, JSON.stringify(o.r));
      tokens.push(o.token);
    }
    assert.deepEqual((await open(code)).r, { ok: false, error: { code: 'share_full', message: 'Este link já foi aberto em muitos aparelhos.', opIndex: null } });
    assert.deepEqual(await leave(tokens[0]), { ok: true });
    assert.deepEqual(await leave(tokens[0]), { ok: true }, 'idempotente');
    assert.deepEqual(await read(tokens[0]), EXPIRED);
    assert.equal((await open(code)).r.ok, true);
    assert.equal((await read(tokens[1])).ok, true);
  });

  it('código inexistente, cancelado, expirado, de lista na lixeira ou de dono desativado: a MESMA resposta', async () => {
    const cancelled = await newList(u.a);
    const cCode = await share(u.a, cancelled.list);
    await ok(u.a, [{ op: 'share.cancel', listId: cancelled.list }]);
    const expired = await newList(u.a);
    const eCode = await share(u.a, expired.list);
    await expireByTime(expired.list);
    const trashed = await newList(u.a);
    const tCode = await share(u.a, trashed.list);
    await ok(u.a, [{ op: 'list.delete', id: trashed.list }]);
    const off = await createUser(db, 'dono.off', { status: 'active' });
    const offList = await newList(off);
    const oCode = await share(off, offList.list);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [off]);
    const answers = [];
    for (const code of [newToken(), cCode, eCode, tCode, oCode, null, '']) answers.push((await open(code)).r);
    for (const a of answers) assert.deepEqual(a, EXPIRED);
  });

  it('apelido: opcional, até 30 caracteres, sem marcas invisíveis, espaços juntados', async () => {
    const ids = await newList(u.a);
    const code = await share(u.a, ids.list);
    assert.equal((await open(code, 'x'.repeat(31))).r.error.code, 'invalid_input');
    await open(code, '  Ana\u202e  da\u00a0 Silva\u200b ');
    await open(code, '   ');
    const nicks = await rows(db, `select nickname from public.share_sessions s join public.share_links l on l.id = s.link_id where l.list_id = $1 order by s.created_at, s.id`, [ids.list]);
    assert.deepEqual(nicks.map((n) => n.nickname), ['Ana da Silva', null]);
  });

  it('o token da sessão nunca é gravado: só sha256(token)', async () => {
    const s = await sharedList(u.a);
    const dump = JSON.stringify(await rows(db, `select to_jsonb(s) as j from public.share_sessions s`));
    assert.ok(!dump.includes(s.token));
    const [row] = await rows(db, `select encode(session_hash, 'hex') as hash from public.share_sessions where session_hash = decode($1, 'hex')`, [h(s.token)]);
    assert.equal(row.hash, h(s.token));
    // Hash em formato errado não casa nada (nem quebra).
    for (const bad of ['', 'zz', h(s.token).toUpperCase(), null]) {
      assert.deepEqual(await svc('select public.share_read($1) as r', [bad]), EXPIRED);
    }
  });
});

describe('apply_shared_ops: só as ops do D4 e só na lista do link', () => {
  it('pode: incluir item (na lista e numa sublista dela), marcar, preço, quantidade, unidade, nome, trocar de sublista, mandar para a lixeira', async () => {
    const s = await sharedList(u.a);
    const newItem = randomUUID();
    const sec2 = randomUUID();
    await ok(u.a, [{ op: 'section.create', id: sec2, listId: s.list, name: 'Limpeza' }]);
    const r = await ops(s.token, [
      { op: 'item.create', id: newItem, listId: s.list, sectionId: s.section, name: 'Macarrão', quantity: 3, unit: 'pacote', priceCents: 450 },
      { op: 'item.update', id: s.rice, checked: true, priceCents: 2799, quantity: 2, unit: 'un', name: 'Arroz integral', sectionId: sec2 },
      { op: 'item.delete', id: s.beans },
      { op: 'item.delete', id: s.beans },
      { op: 'item.create', id: newItem, listId: s.list, name: 'Macarrão', quantity: 3, unit: 'pacote' },
    ]);
    assert.deepEqual(r, { ok: true, applied: 5 });
    const items = await rows(db, `select id, name, quantity::text as q, price_cents, checked, section_id, deleted_at is not null as trash
                                    from public.list_items where list_id = $1 order by name`, [s.list]);
    assert.deepEqual(items.map((i) => [i.name, i.q, i.price_cents, i.checked, i.section_id, i.trash]), [
      ['Arroz integral', '2.000', 2799, true, sec2, false],
      ['Feijão', '2.000', null, false, null, true],
      ['Macarrão', '3.000', 450, false, s.section, false],
    ]);
    // O item mandado para a lixeira vai para a lixeira do DONO (ele pode restaurar).
    await ok(u.a, [{ op: 'item.restore', id: s.beans }]);
  });

  it('ops proibidas são recusadas, uma a uma (forbidden), sem mudar nada', async () => {
    const s = await sharedList(u.a);
    const other = await newList(u.a, 'Outra');
    const market = randomUUID();
    await ok(u.a, [{ op: 'market.create', id: market, name: 'Mercado da dona' }]);
    const before = JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.shopping_lists where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.list_sections where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.list_items where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.markets where owner_id = $1 order by id) x`, [u.a]));
    const forbidden = [
      { op: 'list.create', id: randomUUID(), name: 'Nova' },
      { op: 'list.update', id: s.list, name: 'Renomeada' },
      { op: 'list.update', id: s.list, limitCents: 1 },
      { op: 'list.update', id: s.list, marketId: market },
      { op: 'list.delete', id: s.list },
      { op: 'list.restore', id: s.list },
      { op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: true },
      { op: 'section.create', id: randomUUID(), listId: s.list, name: 'Nova' },
      { op: 'section.update', id: s.section, name: 'Renomeada' },
      { op: 'section.delete', id: s.section },
      { op: 'section.restore', id: s.section },
      { op: 'item.restore', id: s.rice },
      { op: 'purchase.delete', id: randomUUID() },
      { op: 'trash.empty' },
      { op: 'market.create', id: randomUUID(), name: 'Novo' },
      { op: 'market.update', id: market, name: 'Mudado' },
      { op: 'market.delete', id: market },
      { op: 'share.create', id: randomUUID(), listId: s.list },
      { op: 'share.cancel', listId: s.list },
      { op: 'share.cancel', listId: other.list },
    ];
    for (const op of forbidden) {
      const r = await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }, op]);
      assert.deepEqual(r, { ok: false, error: { code: 'forbidden', message: 'Pelo link só dá para incluir itens, alterar itens e mandar itens para a lixeira.', opIndex: 1 } }, op.op);
    }
    for (const op of [{ op: 'apaga.tudo' }, { op: 'item.update', id: s.rice, position: 5 }, { op: 'item.create', id: randomUUID(), listId: s.list, name: 'X', quantity: 1, unit: 'un', checked: true }]) {
      assert.equal((await ops(s.token, [op])).error.code, 'invalid_input', JSON.stringify(op));
    }
    const after = JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.shopping_lists where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.list_sections where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.list_items where owner_id = $1 order by id) x`, [u.a]))
      + JSON.stringify(await rows(db, `select to_jsonb(x) j from (select * from public.markets where owner_id = $1 order by id) x`, [u.a]));
    assert.equal(after, before, 'o lote recusado é desfeito inteiro');
  });

  it('sectionId/itemId/listId de outra lista (da mesma dona ou de outra conta) são recusados como inexistentes', async () => {
    const s = await sharedList(u.a);
    const mine = await newList(u.a, 'Outra da dona');
    const theirs = await newList(u.b, 'Lista do B');
    const attempts = [
      { op: 'item.create', id: randomUUID(), listId: mine.list, name: 'X', quantity: 1, unit: 'un' },
      { op: 'item.create', id: randomUUID(), listId: theirs.list, name: 'X', quantity: 1, unit: 'un' },
      { op: 'item.create', id: randomUUID(), listId: s.list, sectionId: mine.section, name: 'X', quantity: 1, unit: 'un' },
      { op: 'item.create', id: randomUUID(), listId: s.list, sectionId: theirs.section, name: 'X', quantity: 1, unit: 'un' },
      { op: 'item.update', id: s.rice, sectionId: mine.section },
      { op: 'item.update', id: s.rice, sectionId: theirs.section },
      { op: 'item.update', id: mine.rice, checked: true },
      { op: 'item.update', id: theirs.rice, priceCents: 1 },
      { op: 'item.delete', id: mine.beans },
      { op: 'item.delete', id: theirs.beans },
      { op: 'item.update', id: randomUUID(), checked: true },
    ];
    for (const op of attempts) {
      const r = await ops(s.token, [op]);
      assert.equal(r.ok, false, JSON.stringify(op));
      assert.equal(r.error.code, 'not_found', JSON.stringify(op));
    }
    // Reusar o id de um item de outra lista no item.create não toca nele.
    const r = await ops(s.token, [{ op: 'item.create', id: theirs.rice, listId: s.list, name: 'Sequestro', quantity: 1, unit: 'un' }]);
    assert.equal(r.error.code, 'forbidden');
    const [rice] = await rows(db, `select name, list_id, checked, price_cents, deleted_at from public.list_items where id = $1`, [theirs.rice]);
    assert.deepEqual(rice, { name: 'Arroz', list_id: theirs.list, checked: false, price_cents: 2500, deleted_at: null });
    const [{ n }] = await rows(db, `select count(*)::int as n from public.list_items where list_id in ($1, $2) and shopper_marked`, [mine.list, theirs.list]);
    assert.equal(n, 0);
  });

  it('item da lixeira não pode ser alterado pelo comprador; mesmas validações e tetos da Parte 2', async () => {
    const s = await sharedList(u.a);
    await ok(u.a, [{ op: 'item.delete', id: s.beans }]);
    assert.equal((await ops(s.token, [{ op: 'item.update', id: s.beans, checked: true }])).error.code, 'not_found');
    const bad = [
      { op: 'item.update', id: s.rice, quantity: 0 },
      { op: 'item.update', id: s.rice, quantity: 1.5, unit: 'un' },
      { op: 'item.update', id: s.rice, priceCents: -1 },
      { op: 'item.update', id: s.rice, unit: 'tonelada' },
      { op: 'item.update', id: s.rice, name: '   ' },
      { op: 'item.update', id: s.rice, checked: 'sim' },
      { op: 'item.create', id: 'nao-e-uuid', listId: s.list, name: 'X', quantity: 1, unit: 'un' },
    ];
    for (const op of bad) assert.equal((await ops(s.token, [op])).error.code, 'invalid_input', JSON.stringify(op));
    assert.equal((await ops(s.token, [])).error.code, 'invalid_input');
    assert.equal((await ops(s.token, Array.from({ length: 201 }, () => ({ op: 'item.update', id: s.rice, checked: true })))).error.code, 'invalid_input');
    assert.equal((await svc('select public.share_ops($1, $2::jsonb) as r', [h(s.token), '{"op":"item.update"}'])).error.code, 'invalid_input');
    // 300 itens por lista, contando a lixeira.
    await db.query(`insert into public.list_items (id, owner_id, list_id, name, quantity, unit)
                    select gen_random_uuid(), $1, $2, 'Item ' || g, 1, 'un' from generate_series(1, 298) g`, [u.a, s.list]);
    const full = await ops(s.token, [{ op: 'item.create', id: randomUUID(), listId: s.list, name: 'Mais', quantity: 1, unit: 'un' }]);
    assert.equal(full.error.code, 'limit_reached');
  });

  it('o dono ativo é obrigatório: conta desativada => share_expired para quem tem o link', async () => {
    const who = await createUser(db, 'vai.desativar', { status: 'active' });
    const s = await sharedList(who);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [who]);
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual(await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]), EXPIRED);
  });
});

describe('sessão depois de cancelar, expirar ou finalizar', () => {
  for (const [name, kill] of /** @type {[string, (s: any) => Promise<void>][]} */ ([
    ['cancelar', async (s) => { await ok(u.a, [{ op: 'share.cancel', listId: s.list }]); }],
    ['gerar outro link', async (s) => { await share(u.a, s.list); }],
    ['vencer os 7 dias', async (s) => { await expireByTime(s.list); }],
    ['finalizar reaproveitando', async (s) => {
      await ok(u.a, [{ op: 'item.update', id: s.rice, checked: true }, { op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: true }]);
    }],
    ['finalizar encerrando', async (s) => {
      await ok(u.a, [{ op: 'item.update', id: s.rice, checked: true }, { op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: false }]);
    }],
    ['mandar a lista para a lixeira', async (s) => { await ok(u.a, [{ op: 'list.delete', id: s.list }]); }],
  ])) {
    it(`${name}: a sessão morre na hora (read, ops e o próprio código)`, async () => {
      const s = await sharedList(u.a);
      assert.equal((await read(s.token)).ok, true);
      await kill(s);
      assert.deepEqual(await read(s.token), EXPIRED);
      assert.deepEqual(await ops(s.token, [{ op: 'item.update', id: s.rice, checked: false }]), EXPIRED);
      assert.deepEqual((await open(s.code)).r, EXPIRED);
    });
  }

  it('finalizar marca o link como expirado (reaproveitar) e restaurar a lista da lixeira não ressuscita o link', async () => {
    const s = await sharedList(u.a);
    await ok(u.a, [{ op: 'item.update', id: s.rice, checked: true }, { op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: true }]);
    const [l] = await rows(db, `select status, expired_at is not null as e from public.share_links where list_id = $1`, [s.list]);
    assert.deepEqual(l, { status: 'expired', e: true });
    const t = await sharedList(u.a);
    await ok(u.a, [{ op: 'list.delete', id: t.list }]);
    await ok(u.a, [{ op: 'list.restore', id: t.list }]);
    assert.deepEqual(await read(t.token), EXPIRED);
    const [l2] = await rows(db, `select status from public.share_links where list_id = $1`, [t.list]);
    assert.equal(l2.status, 'cancelled');
  });

  it('os preços digitados pelo comprador viram preços pagos do dono no finalize (D8), sem a marca no retrato', async () => {
    const s = await sharedList(u.a, 'Ana');
    await ops(s.token, [{ op: 'item.update', id: s.beans, checked: true, priceCents: 899 }]);
    const purchase = randomUUID();
    await ok(u.a, [{ op: 'list.finalize', id: s.list, purchaseId: purchase, reuse: true }]);
    const [p] = await rows(db, `select items from public.purchases where id = $1`, [purchase]);
    assert.ok(!JSON.stringify(p.items).includes('shopper'));
    assert.ok(!JSON.stringify(p.items).includes('Ana'));
    const pp = await rows(db, `select name, unit_price_cents::int as c from public.price_points where purchase_id = $1`, [purchase]);
    assert.deepEqual(pp, [{ name: 'Feijão', c: 899 }]);
  });
});

describe('marcas do comprador (D6)', () => {
  it('item criado/alterado/apagado pelo link fica marcado com a sessão e o apelido', async () => {
    const s = await sharedList(u.a, 'Ana');
    const created = randomUUID();
    await ops(s.token, [
      { op: 'item.create', id: created, listId: s.list, name: 'Café', quantity: 1, unit: 'un' },
      { op: 'item.update', id: s.rice, checked: true },
      { op: 'item.delete', id: s.beans },
    ]);
    const marks = await asUser(db, u.a, (d) => rows(d, `select name, shopper_marked, shopper_nickname, shopper_session_id is not null as s
                                                         from public.list_items where list_id = $1 order by name`, [s.list]));
    assert.deepEqual(marks, [
      { name: 'Arroz', shopper_marked: true, shopper_nickname: 'Ana', s: true },
      { name: 'Café', shopper_marked: true, shopper_nickname: 'Ana', s: true },
      { name: 'Feijão', shopper_marked: true, shopper_nickname: 'Ana', s: true },
    ]);
    // Sem apelido: marcado, sem nome.
    const anon = await open(s.code, null);
    await ops(anon.token, [{ op: 'item.update', id: s.rice, checked: false }]);
    const [rice] = await rows(db, `select shopper_marked, shopper_nickname from public.list_items where id = $1`, [s.rice]);
    assert.deepEqual(rice, { shopper_marked: true, shopper_nickname: null });
  });

  it('a marca sai quando o dono edita o item; o dono não consegue gravar marca', async () => {
    const s = await sharedList(u.a, 'Ana');
    await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }, { op: 'item.update', id: s.beans, checked: true }]);
    await ok(u.a, [{ op: 'item.update', id: s.rice, quantity: 3 }]);
    const marks = await rows(db, `select name, shopper_marked, shopper_nickname, shopper_session_id from public.list_items where list_id = $1 order by name`, [s.list]);
    assert.deepEqual(marks.map((m) => [m.name, m.shopper_marked, m.shopper_nickname, m.shopper_session_id === null]), [
      ['Arroz', false, null, true],
      ['Feijão', true, 'Ana', false],
    ]);
    // A RPC do dono não tem campo para a marca.
    const forge = await apply(u.a, [{ op: 'item.update', id: s.rice, shopperMarked: true, shopperNickname: 'Forjado' }]);
    assert.equal(forge.error.code, 'invalid_input');
    // Escrita direta: barrada pelo list_guard.
    await assert.rejects(
      asUser(db, u.a, (d) => d.query(`update public.list_items set shopper_marked = true, shopper_nickname = 'Forjado' where id = $1`, [s.rice])),
      /escrita direta não permitida/,
    );
    // Mesmo com o marcador da RPC ligado à mão (o que o PostgREST não deixa), o dono
    // não grava marca: o trigger só confia no marcador do comprador dentro da definer.
    await asUser(db, u.a, async (d) => {
      await d.exec('begin');
      try {
        await d.query(`select set_config('equilibrio.list_ops', 'on', true), set_config('equilibrio.shared_ops', 'on', true)`);
        await d.query(`update public.list_items set shopper_marked = true, shopper_nickname = 'Forjado' where id = $1`, [s.rice]);
        await d.query(`insert into public.list_items (id, owner_id, list_id, name, quantity, unit, shopper_marked, shopper_nickname)
                       values ($1, $2, $3, 'Forjado', 1, 'un', true, 'Forjado')`, [randomUUID(), u.a, s.list]);
        await d.exec('commit');
      } catch (err) {
        await d.exec('rollback');
        throw err;
      }
    });
    const [{ n }] = await rows(db, `select count(*)::int as n from public.list_items where shopper_nickname = 'Forjado'`);
    assert.equal(n, 0);
  });

  it('quando a sessão sai, o item continua marcado (o apelido fica até a retenção)', async () => {
    const s = await sharedList(u.a, 'Bia');
    await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]);
    await leave(s.token);
    const [rice] = await rows(db, `select shopper_marked, shopper_nickname, shopper_session_id from public.list_items where id = $1`, [s.rice]);
    assert.deepEqual(rice, { shopper_marked: true, shopper_nickname: 'Bia', shopper_session_id: null });
  });
});

describe('limites do comprador (D10)', () => {
  it('ops: 60 lotes por minuto por SESSÃO (o 61º => rate_limited; outra sessão segue)', async () => {
    const s = await sharedList(u.a);
    await resetShareRate();
    const call = (/** @type {string} */ t) => svc('select public.share_ops($1, $2::jsonb) as r', [h(t), JSON.stringify([{ op: 'item.update', id: s.rice, checked: true }])]);
    for (let i = 0; i < 60; i++) assert.equal((await call(s.token)).ok, true, `lote ${i + 1}`);
    assert.deepEqual(await call(s.token), { ok: false, error: { code: 'rate_limited', message: 'Muitas alterações seguidas. Aguarde um minuto.', opIndex: null } });
    const other = await open(s.code);
    assert.equal((await call(other.token)).ok, true);
  });

  it('read: 60 leituras por minuto por sessão', async () => {
    const s = await sharedList(u.a);
    await resetShareRate();
    for (let i = 0; i < 60; i++) assert.equal((await svc('select public.share_read($1) as r', [h(s.token)])).ok, true);
    assert.equal((await svc('select public.share_read($1) as r', [h(s.token)])).error.code, 'rate_limited');
  });

  it('sem freio global (QA-37): 300 códigos inválidos não impedem ninguém de abrir com o código certo', async () => {
    const fresh = await newList(u.a);
    const code = await share(u.a, fresh.list);
    await resetShareRate();
    for (let i = 0; i < 300; i++) assert.equal((await open(newToken())).r.error.code, 'share_expired');
    const { r } = await open(code, 'Vítima');
    assert.equal(r.ok, true, JSON.stringify(r));
    // O código inválido não deixa rastro global (só o limite por IP, na Edge Function).
    assert.deepEqual(await rows(db, `select bucket from public.rate_limits where bucket = 'share_open_bad'`), []);
  });
});

describe('conta do dono: senha provisória, desativação e troca de senha (QA-38)', () => {
  /** Situação do link da lista. @param {string} listId */
  const linkStatus = async (listId) => (await rows(db, 'select status from public.share_links where list_id = $1 order by created_at desc limit 1', [listId]))[0].status;

  it('senha provisória: o link é cancelado na hora e a sessão morre (read e ops)', async () => {
    const owner = await createUser(db, `temp.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    const keep = await sharedList(u.b);
    await db.query('update public.profiles set must_change_password = true where id = $1', [owner]);
    assert.equal(await linkStatus(s.list), 'cancelled');
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual(await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]), EXPIRED);
    // Trocar a senha provisória (volta a ficar "ativa") não ressuscita nada.
    await db.query('update public.profiles set must_change_password = false where id = $1', [owner]);
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual((await open(s.code)).r, EXPIRED);
    assert.equal((await read(keep.token)).ok, true, 'o link de outra conta não muda');
  });

  it('desativar e reativar: o link fica cancelado e a sessão antiga continua morta', async () => {
    const owner = await createUser(db, `reat.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [owner]);
    assert.equal(await linkStatus(s.list), 'cancelled');
    await db.query(`update public.profiles set status = 'active', disabled_reason = null where id = $1`, [owner]);
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual((await open(s.code)).r, EXPIRED);
    // Depois de reativado, o dono gera outro link normalmente.
    const code2 = await share(owner, s.list);
    assert.equal((await open(code2)).r.ok, true);
  });

  it('desativação pela rotina de inatividade também cancela', async () => {
    const owner = await createUser(db, `inat.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'inactivity' where id = $1`, [owner]);
    assert.equal(await linkStatus(s.list), 'cancelled');
    assert.deepEqual(await read(s.token), EXPIRED);
  });

  it('trocar a senha (qualquer caminho que mude auth.users.encrypted_password) cancela os links', async () => {
    const owner = await createUser(db, `troca.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    const other = await sharedList(owner);
    await db.query(`update auth.users set encrypted_password = 'outro-hash' where id = $1`, [owner]);
    assert.equal(await linkStatus(s.list), 'cancelled');
    assert.equal(await linkStatus(other.list), 'cancelled');
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual(await read(other.token), EXPIRED);
  });

  it('mudanças que não tocam situação nem senha não cancelam; link vencido vira expired, não cancelled', async () => {
    const owner = await createUser(db, `outro.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.query(`update auth.users set email = $2 where id = $1`, [owner, `x.${randomUUID().slice(0, 6)}@exemplo.invalid`]);
    await db.query('update public.profiles set must_change_password = false where id = $1', [owner]);
    assert.equal(await linkStatus(s.list), 'active');
    assert.equal((await read(s.token)).ok, true);
    await expireByTime(s.list, '1 hour');
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [owner]);
    const [l] = await rows(db, 'select status, cancelled_at, expired_at is not null as exp from public.share_links where list_id = $1', [s.list]);
    assert.deepEqual(l, { status: 'expired', cancelled_at: null, exp: true });
  });

  it('mesmo sem os triggers, a sessão e a abertura exigem dono ativo e sem senha provisória', async () => {
    const owner = await createUser(db, `semtrg.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.exec('alter table public.profiles disable trigger profiles_share_cancel_links');
    try {
      await db.query('update public.profiles set must_change_password = true where id = $1', [owner]);
      assert.equal(await linkStatus(s.list), 'active', 'premissa: sem o trigger o link segue ativo');
      assert.deepEqual(await read(s.token), EXPIRED);
      assert.deepEqual(await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]), EXPIRED);
      assert.deepEqual((await open(s.code)).r, EXPIRED);
      await db.query('update public.profiles set must_change_password = false where id = $1', [owner]);
      assert.equal((await read(s.token)).ok, true, 'a conferência é a mesma do is_active_user');
    } finally {
      await db.exec('alter table public.profiles enable trigger profiles_share_cancel_links');
    }
  });

  it('as funções novas não são executáveis por nenhum papel do PostgREST', async () => {
    for (const fn of ['app_private.share_cancel_owner_links(uuid)', 'public.share_profiles_cancel_links()', 'public.share_auth_password_cancel_links()']) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        const [{ ok: can }] = await rows(db, 'select has_function_privilege($1, $2, \'execute\') as ok', [role, fn]);
        assert.equal(can, false, `${role} ${fn}`);
      }
    }
  });
});

describe('marcas de direção do texto nos nomes (QA-39)', () => {
  const MARKS = ['\u202a', '\u202b', '\u202c', '\u202d', '\u202e', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u061c'];

  it('pelo link: item.create e item.update guardam o nome sem as marcas', async () => {
    const s = await sharedList(u.a);
    for (const mark of MARKS) {
      const id = randomUUID();
      assert.equal((await ops(s.token, [{ op: 'item.create', id, listId: s.list, name: `Arroz${mark} 5kg`, quantity: 1, unit: 'un' }])).ok, true);
      const [{ name }] = await rows(db, 'select name from public.list_items where id = $1', [id]);
      assert.equal(name, 'Arroz 5kg', JSON.stringify(mark));
    }
    assert.equal((await ops(s.token, [{ op: 'item.update', id: s.rice, name: '\u2067Feijão\u2069 preto\u202e' }])).ok, true);
    const [{ name }] = await rows(db, 'select name from public.list_items where id = $1', [s.rice]);
    assert.equal(name, 'Feijão preto');
    const r = await ops(s.token, [{ op: 'item.create', id: randomUUID(), listId: s.list, name: '\u202e\u200f', quantity: 1, unit: 'un' }]);
    assert.equal(r.error.code, 'invalid_input', 'só marcas = nome vazio');
  });

  it('pelo dono (apply_list_ops): o mesmo conjunto em lista, sublista e item', async () => {
    const ids = { list: randomUUID(), section: randomUUID(), item: randomUUID() };
    await ok(u.a, [
      { op: 'list.create', id: ids.list, name: 'Mercado\u202e do mês', limitCents: 1000 },
      { op: 'section.create', id: ids.section, listId: ids.list, name: '\u2066Limpeza\u2069' },
      { op: 'item.create', id: ids.item, listId: ids.list, name: `Sabão${MARKS.join('')} em pó`, quantity: 1, unit: 'un' },
    ]);
    const [x] = await rows(db, `select (select name from public.shopping_lists where id = $1) l,
      (select name from public.list_sections where id = $2) s, (select name from public.list_items where id = $3) i`, [ids.list, ids.section, ids.item]);
    assert.deepEqual(x, { l: 'Mercado do mês', s: 'Limpeza', i: 'Sabão em pó' });
  });

  it('apelido: o U+061C também sai', async () => {
    const ids = await newList(u.a);
    const code = await share(u.a, ids.list);
    const { token } = await open(code, 'Ana\u061cMaria');
    const [{ nickname }] = await rows(db, `select nickname from public.share_sessions where session_hash = decode($1, 'hex')`, [h(token)]);
    assert.equal(nickname, 'AnaMaria');
  });
});

describe('isolamento: admin, outra conta, anon e service_role', () => {
  it('admin e outra conta não veem link nem sessão; anon não tem acesso nenhum', async () => {
    const s = await sharedList(u.a, 'Ana');
    const [link] = await rows(db, `select id from public.share_links where list_id = $1 and status = 'active'`, [s.list]);
    for (const who of [u.b, u.admin]) {
      assert.deepEqual(await asUser(db, who, (d) => rows(d, 'select id from public.share_links where list_id = $1', [s.list])), []);
      assert.deepEqual(await asUser(db, who, (d) => rows(d, 'select id from public.share_sessions where link_id = $1', [link.id])), []);
      assert.deepEqual(await asUser(db, who, (d) => rows(d, `select id from public.list_items where list_id = $1`, [s.list])), []);
    }
    await assert.rejects(asAnon(db, (d) => d.query('select id from public.share_links')), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query('select id from public.share_sessions')), /permission denied/);
    // O dono vê os próprios links e sessões, sem as colunas de hash.
    assert.equal((await asUser(db, u.a, (d) => rows(d, 'select id from public.share_links where list_id = $1', [s.list]))).length, 1);
    assert.deepEqual((await asUser(db, u.a, (d) => rows(d, 'select nickname from public.share_sessions s join public.share_links l on l.id = s.link_id where l.list_id = $1', [s.list]))), [{ nickname: 'Ana' }]);
    await assert.rejects(asUser(db, u.a, (d) => d.query('select token_hash from public.share_links')), /permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query('select session_hash from public.share_sessions')), /permission denied/);
  });

  it('ninguém do PostgREST lê os hashes (nem service_role); o dono não escreve direto', async () => {
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const [g] = await rows(db, `select has_column_privilege($1, 'public.share_links', 'token_hash', 'select') as l,
                                         has_column_privilege($1, 'public.share_sessions', 'session_hash', 'select') as s`, [role]);
      assert.deepEqual(g, { l: false, s: false }, role);
    }
    await assert.rejects(asService(db, (d) => d.query('select token_hash from public.share_links')), /permission denied/);
    const s = await sharedList(u.a);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`update public.share_links set status = 'cancelled', cancelled_at = now() where list_id = $1`, [s.list])), /escrita direta não permitida/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`insert into public.share_links (id, owner_id, list_id, token_hash, expires_at) values ($1, $2, $3, decode($4, 'hex'), now() + interval '1 day')`, [randomUUID(), u.a, s.list, h('meu-codigo')])), /escrita direta não permitida/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`delete from public.share_links where list_id = $1`, [s.list])), /permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`insert into public.share_sessions (link_id, owner_id, session_hash) select id, owner_id, decode($1, 'hex') from public.share_links limit 1`, [h('x')])), /permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`delete from public.share_sessions`)), /permission denied/);
  });

  it('o lado do comprador é só do service_role (funções do public e do app_private)', async () => {
    const fns = await rows(db, `select n.nspname || '.' || p.proname as f,
                                       has_function_privilege('anon', p.oid, 'execute') as anon,
                                       has_function_privilege('authenticated', p.oid, 'execute') as authd,
                                       has_function_privilege('service_role', p.oid, 'execute') as svc,
                                       p.prosecdef, p.proconfig
                                  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                                 where p.proname in ('share_open', 'share_read', 'share_ops', 'share_leave', 'apply_shared_ops', 'share_session_lookup')
                                 order by 1`);
    assert.deepEqual(fns.map((f) => [f.f, f.anon, f.authd, f.svc, f.prosecdef]), [
      ['app_private.apply_shared_ops', false, false, true, true],
      ['app_private.share_leave', false, false, true, true],
      ['app_private.share_open', false, false, true, true],
      ['app_private.share_read', false, false, true, true],
      ['app_private.share_session_lookup', false, false, false, true],
      ['public.share_leave', false, false, true, false],
      ['public.share_open', false, false, true, false],
      ['public.share_ops', false, false, true, false],
      ['public.share_read', false, false, true, false],
    ]);
    for (const f of fns) assert.deepEqual(f.proconfig, ['search_path=""'], f.f);
    const s = await sharedList(u.a);
    await assert.rejects(asUser(db, u.b, (d) => d.query('select public.share_read($1)', [h(s.token)])), /permission denied/);
    await assert.rejects(asAnon(db, (d) => d.query('select public.share_ops($1, $2::jsonb)', [h(s.token), '[]'])), /permission denied/);
  });

  it('o share_guard: só a situação muda, e um link cancelado não volta a valer (nem para o superusuário)', async () => {
    const s = await sharedList(u.a);
    await assert.rejects(db.query(`update public.share_links set expires_at = expires_at + interval '1 day' where list_id = $1`, [s.list]), /só a situação/);
    await assert.rejects(db.query(`update public.share_links set token_hash = decode($2, 'hex') where list_id = $1`, [s.list, h('outro')]), /só a situação/);
    await ok(u.a, [{ op: 'share.cancel', listId: s.list }]);
    await assert.rejects(db.query(`update public.share_links set status = 'active', cancelled_at = null where list_id = $1`, [s.list]), /não volta a valer/);
    await assert.rejects(db.query(`insert into public.share_links (id, owner_id, list_id, token_hash, expires_at) values ($1, $2, $3, decode($4, 'hex'), now() + interval '8 days')`, [randomUUID(), u.a, s.list, h('longo')]), /share_links_expiry_check/);
    // Link sempre do mesmo dono da lista (FK composta).
    const theirs = await newList(u.b);
    await assert.rejects(db.query(`insert into public.share_links (id, owner_id, list_id, token_hash, expires_at) values ($1, $2, $3, decode($4, 'hex'), now() + interval '1 day')`, [randomUUID(), u.a, theirs.list, h('alheio')]), /share_links_list_fk/);
  });
});

describe('retenção (D11): job_purge_share_links', () => {
  it('apaga links e sessões 24 h depois de cancelados/expirados; os itens perdem o apelido e ficam marcados', async () => {
    const who = await createUser(db, 'retencao', { status: 'active' });
    const old = await sharedList(who, 'Carla');
    await ops(old.token, [{ op: 'item.update', id: old.rice, checked: true }]);
    await ok(who, [{ op: 'share.cancel', listId: old.list }]);
    const recent = await sharedList(who, 'Duda');
    await ops(recent.token, [{ op: 'item.update', id: recent.rice, checked: true }]);
    await ok(who, [{ op: 'share.cancel', listId: recent.list }]);
    const timed = await sharedList(who, 'Eva');
    await expireByTime(timed.list, '1 hour');
    const alive = await sharedList(who, 'Fê');
    await ops(alive.token, [{ op: 'item.update', id: alive.rice, checked: true }]);
    // O cancelamento do primeiro foi há 25 h.
    await db.exec('alter table public.share_links disable trigger share_links_guard');
    await db.query(`update public.share_links set cancelled_at = now() - interval '25 hours' where list_id = $1`, [old.list]);
    await db.exec('alter table public.share_links enable trigger share_links_guard');

    const [{ n }] = await rows(db, 'select public.job_purge_share_links() as n');
    assert.ok(n >= 1, 'o banco dos testes é compartilhado: outros links vencidos também saem');
    const links = await rows(db, `select list_id, status from public.share_links where owner_id = $1`, [who]);
    const byList = Object.fromEntries(links.map((l) => [l.list_id, l.status]));
    assert.equal(byList[old.list], undefined, 'saiu (25 h)');
    assert.equal(byList[recent.list], 'cancelled', 'fica (menos de 24 h)');
    assert.equal(byList[timed.list], 'expired', 'vencido pela data vira expired; sai 24 h depois');
    assert.equal(byList[alive.list], 'active');
    const items = await rows(db, `select list_id, shopper_marked, shopper_nickname, shopper_session_id from public.list_items where id = any($1::uuid[])`, [[old.rice, recent.rice, alive.rice]]);
    const it2 = Object.fromEntries(items.map((i) => [i.list_id, i]));
    assert.deepEqual(it2[old.list], { list_id: old.list, shopper_marked: true, shopper_nickname: null, shopper_session_id: null });
    assert.equal(it2[recent.list].shopper_nickname, 'Duda');
    assert.equal(it2[alive.list].shopper_nickname, 'Fê');
    assert.deepEqual(await rows(db, `select 1 from public.share_sessions s where s.session_hash = decode($1, 'hex')`, [h(old.token)]), []);
    assert.equal((await read(alive.token)).ok, true);

    // O vencido pela data sai 24 h depois do vencimento.
    await db.exec('alter table public.share_links disable trigger share_links_guard');
    await db.query(`update public.share_links set expired_at = now() - interval '25 hours' where list_id = $1`, [timed.list]);
    await db.exec('alter table public.share_links enable trigger share_links_guard');
    assert.equal((await rows(db, 'select public.job_purge_share_links() as n'))[0].n, 1);
    assert.deepEqual(await rows(db, `select 1 from public.share_links where list_id = $1`, [timed.list]), []);
  });

  it('a rotina não é executável por clientes', async () => {
    const [f] = await rows(db, `select has_function_privilege('authenticated', 'public.job_purge_share_links()', 'execute') a,
                                       has_function_privilege('service_role', 'public.job_purge_share_links()', 'execute') s`);
    assert.deepEqual(f, { a: false, s: false });
  });
});

describe('exportação e exclusão da conta', () => {
  it('export_lists traz os links (validade, situação, sessões) e as marcas, sem hash e sem token', async () => {
    const who = await createUser(db, 'exporta', { status: 'active' });
    const s = await sharedList(who, 'Gabi');
    await ops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]);
    const [{ r }] = await asService(db, (d) => rows(d, 'select public.export_lists($1) as r', [who]));
    assert.equal(r.shareLinks.length, 1);
    assert.deepEqual(Object.keys(r.shareLinks[0]).sort(), ['cancelledAt', 'createdAt', 'expiredAt', 'expiresAt', 'id', 'listId', 'sessions', 'status']);
    assert.equal(r.shareLinks[0].status, 'active');
    assert.equal(r.shareLinks[0].sessions, 1);
    const rice = r.lists[0].items.find((/** @type {any} */ i) => i.id === s.rice);
    assert.equal(rice.shopperMarked, true);
    assert.equal(rice.shopperNickname, 'Gabi');
    const text = JSON.stringify(r);
    for (const secret of [s.code, s.token, h(s.code), h(s.token), 'hash']) assert.ok(!text.includes(secret), secret);
  });

  it('excluir a conta apaga links e sessões (cascata)', async () => {
    const who = await createUser(db, 'vai.sair', { status: 'active' });
    const s = await sharedList(who, 'Hel');
    await db.query('delete from auth.users where id = $1', [who]);
    assert.deepEqual(await rows(db, 'select 1 from public.share_links where owner_id = $1', [who]), []);
    assert.deepEqual(await rows(db, 'select 1 from public.share_sessions where owner_id = $1', [who]), []);
    assert.deepEqual(await read(s.token), EXPIRED);
  });
});
