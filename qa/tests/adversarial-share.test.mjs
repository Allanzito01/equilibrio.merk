// @ts-check
// Testes ADVERSARIAIS da Parte 4 (link compartilhado): banco (0017) e Edge Function
// `share`. É a primeira superfície aberta a quem NÃO tem conta e que escreve dados.
// Relatório: docs/reviews/p4.md. Contrato: docs/plano-parte-4.md, docs/api.md
// ("Link compartilhado (Parte 4)") e docs/security.md §7.
//
// QA-37..40 foram corrigidos (migration 0018 e função share) e viraram test(). Achado
// novo: use `finding('QA-xx', ...)` de support/finding.mjs, que aparece como TODO.
//
// SHR-1  código e token: entropia, formato, nunca gravados nem logados
// SHR-2  força bruta: limite por IP (cabeçalho forjado), sem freio global (QA-37), timing
// SHR-3  sessão do comprador: depois de cancelar/expirar/finalizar, 6ª sessão, troca de lista, leave
// SHR-4  apply_shared_ops: ops fora do D4, ids de outra lista/conta, lixeira, campos extras, tetos
// SHR-5  dono: share.create/cancel/status alheios, share_close direto, 20 por dia, marcas forjadas
// SHR-6  isolamento: admin, conta inativa, outra conta
// SHR-7  retenção (24 h) com link velho e link novo na mesma lista
// SHR-8  conta: export sem hash/token, delete apaga tudo
// SHR-9  grants: inventário das funções e colunas novas
// SHR-10 Edge: CORS, verify_jwt, cabeçalhos, erros sem detalhe, tamanho do corpo
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { as, asAnon, asService, asUser, createDb, createUser, resetListOpsRate, rows } from '../../supabase/tests/support/db.mjs';
import { setupEdge, ORIGIN, ANON_KEY } from '../../supabase/tests/support/edge.mjs';
import { SHARE_OPEN_IP_LIMIT, SHARE_MAX_BODY_BYTES } from '../../supabase/functions/_shared/handlers/share.js';
import { randomToken } from '../../supabase/functions/_shared/crypto.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Mensagens de teste só com ASCII visível (o executor do node:test engole invisíveis). @param {unknown} s */
const esc = (s) => JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// ---------------------------------------------------------------------------
// Banco (PGlite + migrations reais), como a Edge Function chama (service_role)
// ---------------------------------------------------------------------------
/** @type {import('@electric-sql/pglite').PGlite} */
let db;
/** @type {Record<string, string>} */
const u = {};
await (async () => {
  db = await createDb();
  u.a = await createUser(db, 'qa.dona', { status: 'active' });
  u.b = await createUser(db, 'qa.outro', { status: 'active' });
  u.admin = await createUser(db, 'qa.admin', { role: 'admin', status: 'active' });
})();

/** @param {string} s */
const h = (s) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const EXPIRED = { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.', opIndex: null } };

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}
/** @param {string} who @param {unknown} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.equal(r.ok, true, esc(r));
  return r;
}
const resetShareRate = () => db.query(`delete from public.rate_limits where bucket like 'share\\_%' and bucket <> 'share_create'`);
/** @param {string} sql @param {any[]} params */
async function svc(sql, params) {
  const [r] = await asService(db, (d) => rows(d, sql, params));
  return r.r;
}
/** @param {string|null} code @param {string|null} [nickname] */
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
/** @param {string} token @param {unknown} list */
async function sops(token, list) {
  await resetShareRate();
  return svc('select public.share_ops($1, $2::jsonb) as r', [h(token), JSON.stringify(list)]);
}
/** @param {string} token */
const leave = (token) => svc('select public.share_leave($1) as r', [h(token)]);

/** @param {string} who */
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
/** @param {string} who @param {string} listId */
async function share(who, listId) {
  await db.query(`delete from public.rate_limits where bucket = 'share_create'`);
  const r = await ok(who, [{ op: 'share.create', id: randomUUID(), listId }]);
  return /** @type {string} */ (r.shareCode);
}
/** @param {string} who @param {string|null} [nickname] */
async function sharedList(who, nickname = 'Ana') {
  const ids = await newList(who);
  const code = await share(who, ids.list);
  const { r, token } = await open(code, nickname);
  assert.equal(r.ok, true, esc(r));
  return { ...ids, code, token };
}
/** Snapshot das 3 tabelas da lista (para provar "nada mudou"). @param {string} listId */
async function snapshot(listId) {
  return JSON.stringify(await rows(db, `
    select (select jsonb_agg(to_jsonb(l)) from public.shopping_lists l where l.id = $1) l,
           (select jsonb_agg(to_jsonb(s) order by s.id) from public.list_sections s where s.list_id = $1) s,
           (select jsonb_agg(to_jsonb(i) order by i.id) from public.list_items i where i.list_id = $1) i`, [listId]));
}
/** @param {string} listId @param {string} [ago] */
async function expireByTime(listId, ago = '1 day') {
  await db.exec('alter table public.share_links disable trigger share_links_guard');
  await db.query(
    `update public.share_links set created_at = now() - $2::interval - interval '7 days', expires_at = now() - $2::interval
      where list_id = $1 and status = 'active'`, [listId, ago]);
  await db.exec('alter table public.share_links enable trigger share_links_guard');
}
/** Recua o fechamento de todos os links fechados (simula o tempo passar). @param {string} interval */
async function ageClosedLinks(interval) {
  await db.exec('alter table public.share_links disable trigger share_links_guard');
  await db.query(`update public.share_links set cancelled_at = cancelled_at - $1::interval, expired_at = expired_at - $1::interval,
                   created_at = created_at - $1::interval, expires_at = expires_at - $1::interval where status <> 'active'`, [interval]);
  await db.exec('alter table public.share_links enable trigger share_links_guard');
}

// ===========================================================================
describe('SHR-1 · código e token: entropia, formato, nunca gravados', () => {
  it('share_new_code: 5000 códigos de 43 caracteres base64url, todos diferentes e sem viés de caractere', async () => {
    const codes = (await rows(db, 'select app_private.share_new_code() as c from generate_series(1, 5000)')).map((r) => r.c);
    for (const c of codes) assert.match(c, /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/, 'último caractere de 32 bytes em base64 carrega só 4 bits');
    assert.equal(new Set(codes).size, codes.length);
    // Qui-quadrado nos 42 primeiros caracteres (64 símbolos, 63 g.l.; p=1e-6 ~ 125).
    const ALPHA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const freq = new Array(64).fill(0);
    for (const c of codes) for (let i = 0; i < 42; i++) freq[ALPHA.indexOf(c[i])]++;
    const exp = (codes.length * 42) / 64;
    const chi2 = freq.reduce((s, f) => s + (f - exp) ** 2 / exp, 0);
    assert.ok(chi2 < 140, `qui-quadrado ${chi2.toFixed(1)}`);
    // Vem do CSPRNG do servidor: 3 gen_random_uuid() condensados por sha256; volátil.
    const [f] = await rows(db, `select provolatile, prosrc from pg_proc where oid = 'app_private.share_new_code()'::regprocedure`);
    assert.equal(f.provolatile, 'v');
    assert.equal((f.prosrc.match(/gen_random_uuid\(\)/g) ?? []).length, 3);
    assert.match(f.prosrc, /sha256/);
    assert.doesNotMatch(f.prosrc, /random\(\)|clock|now\(\)|md5/i, 'sem fonte previsível');
  });

  it('token da sessão (Edge): getRandomValues de 32 bytes, 43 caracteres, sem viés; nunca Math.random', () => {
    let asked = 0;
    const zeros = randomToken(32, (a) => { asked = a.length; return a.fill(0); });
    assert.equal(asked, 32);
    assert.equal(zeros, 'A'.repeat(43), 'o token é exatamente os bytes do CSPRNG');
    const toks = Array.from({ length: 5000 }, () => randomToken());
    assert.equal(new Set(toks).size, 5000);
    for (const t of toks.slice(0, 200)) assert.match(t, /^[A-Za-z0-9_-]{43}$/);
    const src = readFileSync(join(root, 'supabase/functions/_shared/crypto.js'), 'utf8');
    assert.doesNotMatch(src, /Math\.random/);
  });

  it('pelo fluxo HTTP inteiro, o código e o token não ficam em NENHUMA tabela, log ou erro (só o hash)', async () => {
    const e = await setupEdge();
    const a = await e.seedUser('qa.vaz');
    const s = await e.newShare(a);
    const o = await e.call('share', { action: 'open', code: s.code, nickname: 'Bia', accept18: true, acceptTerms: true });
    assert.equal(o.status, 200, esc(o.json));
    const tok = o.json.data.sessionToken;
    // Exercita os caminhos de erro também (op recusada, sessão morta, código ruim).
    await e.call('share', { action: 'ops', sessionToken: tok, ops: [{ op: 'list.delete', id: s.listId }] });
    await e.call('share', { action: 'open', code: s.code + 'x', accept18: true, acceptTerms: true });
    await e.call('share', { action: 'ops', sessionToken: tok, ops: [{ op: 'item.create', id: randomUUID(), listId: s.listId, name: 'a\u0000', quantity: 1, unit: 'un' }] });
    await e.call('share', { action: 'leave', sessionToken: tok });
    const tables = await rows(e.db, `select n.nspname || '.' || c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
                                     where c.relkind = 'r' and n.nspname in ('public', 'auth', 'app_private')`);
    assert.ok(tables.length >= 10);
    const needles = [s.code, tok, Buffer.from(s.code).toString('hex'), Buffer.from(tok).toString('hex')];
    for (const { t } of tables) {
      const dump = JSON.stringify(await rows(e.db, `select to_jsonb(x) as j from ${t} x`));
      for (const n of needles) assert.ok(!dump.includes(n), `${t} contém o código/token`);
    }
    const logs = JSON.stringify(e.logs);
    const calls = JSON.stringify(e.fake.state);
    for (const n of [s.code, tok]) {
      assert.ok(!logs.includes(n), 'log');
      assert.ok(!calls.includes(n), 'requisições ao backend');
    }
    // O hash do código está no banco (é o que o banco guarda) e não sai por nenhuma resposta.
    const [{ hex }] = await rows(e.db, `select encode(token_hash, 'hex') hex from public.share_links where list_id = $1`, [s.listId]);
    assert.equal(hex, h(s.code));
  });
});

// ===========================================================================
describe('SHR-2 · força bruta e timing', () => {
  it('limite por IP do open: X-Forwarded-For forjado à esquerda NÃO dá IP novo; toda tentativa conta, válida ou não', async () => {
    const e = await setupEdge();
    const a = await e.seedUser('qa.ip');
    const s = await e.newShare(a);
    const real = '203.0.113.50';
    const out = [];
    for (let i = 0; i < SHARE_OPEN_IP_LIMIT.max + 3; i++) {
      const code = i === 5 ? s.code : newToken();
      out.push((await e.call('share', { action: 'open', code, accept18: true, acceptTerms: true }, { ip: `10.${i}.0.1, 198.51.${i}.9, ${real}` })).json.error?.code ?? 'ok');
    }
    assert.equal(out.filter((c) => c === 'rate_limited').length, 3, out.join(','));
    assert.equal(out[5], 'ok');
    // Sem aceite de 18+ também conta (o limite vem antes de qualquer validação).
    const other = '203.0.113.51';
    for (let i = 0; i < SHARE_OPEN_IP_LIMIT.max; i++) await e.call('share', { action: 'open', code: 'x' }, { ip: other });
    assert.equal((await e.call('share', { action: 'open', code: s.code, accept18: true, acceptTerms: true }, { ip: other })).json.error.code, 'rate_limited');
    // A tabela de limites guarda só o hash do IP.
    const dump = JSON.stringify(await rows(e.db, 'select * from public.rate_limits'));
    for (const ip of [real, other, '10.1.0.1']) assert.ok(!dump.includes(ip));
  });

  it('cf-connecting-ip é a fonte confiada (premissa QA-03): cada valor é um balde próprio — conferir no projeto hospedado', async () => {
    const e = await setupEdge();
    const codes = [];
    for (let i = 0; i < SHARE_OPEN_IP_LIMIT.max + 5; i++) {
      codes.push((await e.call('share', { action: 'open', code: newToken(), accept18: true, acceptTerms: true },
        { ip: '203.0.113.60', headers: { 'cf-connecting-ip': `192.0.2.${i + 1}` } })).json.error.code);
    }
    assert.deepEqual([...new Set(codes)], ['share_expired'], 'se a borda não sobrescrever o cabeçalho, o limite por IP some (o código de 256 bits continua inviável de chutar)');
  });

  it('código inexistente, cancelado e expirado: mesma resposta, nenhum rastro global e tempo da mesma ordem', async (t) => {
    const c = await newList(u.a);
    const cCode = await share(u.a, c.list);
    await ok(u.a, [{ op: 'share.cancel', listId: c.list }]);
    const x = await newList(u.a);
    const xCode = await share(u.a, x.list);
    await expireByTime(x.list);
    const f = await newList(u.a);
    const fCode = await share(u.a, f.list);
    await ok(u.a, [{ op: 'item.update', id: f.rice, checked: true }]);
    await ok(u.a, [{ op: 'list.finalize', id: f.list, purchaseId: randomUUID(), reuse: true }]);
    /** @type {Record<string, number[]>} */
    const times = { inexistente: [], cancelado: [], expirado: [] };
    const N = 120;
    for (let i = 0; i < N; i++) {
      for (const [k, code] of /** @type {[string, string][]} */ ([['inexistente', newToken()], ['cancelado', cCode], ['expirado', xCode]])) {
        await resetShareRate();
        const t0 = performance.now();
        const { r } = await open(code);
        times[k].push(performance.now() - t0);
        assert.deepEqual(r, EXPIRED, k);
        // QA-37: sem freio global; nenhum caso deixa contador no banco.
        assert.deepEqual(await rows(db, `select bucket from public.rate_limits where bucket like 'share\\_open%'`), [], k);
      }
    }
    assert.deepEqual((await open(fCode)).r, EXPIRED, 'finalizado também');
    const med = (/** @type {number[]} */ a) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
    const m = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, med(v)]));
    t.diagnostic(`mediana (ms, PGlite): ${JSON.stringify(m)}`);
    const vals = Object.values(m);
    assert.ok(Math.max(...vals) / Math.min(...vals) < 5, 'diferença de tempo grosseira entre os casos');
    await resetShareRate();
  });

  test('[QA-37] código válido abre mesmo depois de 200 códigos inválidos de outras conexões na última hora (o freio global não vira negação de serviço)', async () => {
    const s = await newList(u.a);
    const code = await share(u.a, s.list);
    await resetShareRate();
    // 200 inválidos/hora: 2 IPs x 20 a cada 10 min = 240/h, abaixo do limite por IP.
    assert.ok((SHARE_OPEN_IP_LIMIT.max * 3600) / SHARE_OPEN_IP_LIMIT.windowSeconds * 2 >= 200);
    for (let i = 0; i < 200; i++) await open(newToken());
    // Janela fixa que conta mesmo acima do teto: repetir a cada hora mantém o freio ligado.
    const r = (await open(code, 'Vítima')).r;
    await resetShareRate();
    assert.equal(r.ok, true, `quem recebeu o link legítimo recebe ${esc(String(r.error?.code))}`);
  });
});

// ===========================================================================
describe('SHR-3 · sessão do comprador', () => {
  it('depois de cancelar, gerar outro, vencer, finalizar (2 formas), lixeira e dono desativado: read/ops/open com o mesmo token e código => share_expired; leave segue null', async () => {
    const cases = /** @type {[string, (s: any) => Promise<void>][]} */ ([
      ['cancelar', async (s) => { await ok(u.a, [{ op: 'share.cancel', listId: s.list }]); }],
      ['gerar outro', async (s) => { await share(u.a, s.list); }],
      ['vencer', async (s) => { await expireByTime(s.list, '1 second'); }],
      ['finalizar reaproveitando', async (s) => {
        await ok(u.a, [{ op: 'item.update', id: s.rice, checked: true }]);
        await ok(u.a, [{ op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: true }]);
      }],
      ['finalizar encerrando', async (s) => {
        await ok(u.a, [{ op: 'item.update', id: s.rice, checked: true }]);
        await ok(u.a, [{ op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: false }]);
      }],
      ['lixeira', async (s) => { await ok(u.a, [{ op: 'list.delete', id: s.list }]); }],
    ]);
    for (const [name, kill] of cases) {
      const s = await sharedList(u.a);
      const snap0 = await snapshot(s.list);
      await kill(s);
      const snap1 = await snapshot(s.list);
      assert.deepEqual(await read(s.token), EXPIRED, `${name}: read`);
      assert.deepEqual(await sops(s.token, [{ op: 'item.update', id: s.beans, checked: true }]), EXPIRED, `${name}: ops`);
      assert.deepEqual(await sops(s.token, [{ op: 'item.create', id: randomUUID(), listId: s.list, name: 'X', quantity: 1, unit: 'un' }]), EXPIRED, `${name}: create`);
      assert.deepEqual((await open(s.code)).r, EXPIRED, `${name}: reabrir com o mesmo código`);
      assert.equal(await snapshot(s.list), snap1, `${name}: nada mudou depois de morrer`);
      assert.notEqual(snap0, '', name);
      assert.deepEqual(await leave(s.token), { ok: true }, `${name}: leave`);
      await resetShareRate();
    }
  });

  it('lote do comprador que chega DEPOIS do cancelamento (mesma transação do dono já confirmada) não aplica nada', async () => {
    const s = await sharedList(u.a);
    // O lote é conferido de novo depois do lock do dono: simula a ordem cancel -> ops.
    await ok(u.a, [{ op: 'share.cancel', listId: s.list }]);
    const before = await snapshot(s.list);
    const r = await sops(s.token, Array.from({ length: 50 }, () => ({ op: 'item.create', id: randomUUID(), listId: s.list, name: 'Lote atrasado', quantity: 1, unit: 'un' })));
    assert.deepEqual(r, EXPIRED);
    assert.equal(await snapshot(s.list), before);
  });

  it('6ª sessão => share_full; sessões de link morto não ocupam vaga do link novo; leave alheio impossível sem o token', async () => {
    const ids = await newList(u.a);
    const code1 = await share(u.a, ids.list);
    const t1 = [];
    for (let i = 0; i < 5; i++) t1.push((await open(code1)).token);
    assert.equal((await open(code1)).r.error.code, 'share_full');
    const code2 = await share(u.a, ids.list);
    for (let i = 0; i < 5; i++) assert.equal((await open(code2)).r.ok, true, `link novo, aparelho ${i}`);
    assert.equal((await open(code2)).r.error.code, 'share_full');
    // leave com token qualquer (ou do link velho) não derruba ninguém do link novo.
    assert.deepEqual(await leave(newToken()), { ok: true });
    for (const t of t1) await leave(t);
    assert.equal((await open(code2)).r.error.code, 'share_full', 'sair do link velho não libera vaga no novo');
    const [{ n }] = await rows(db, `select count(*)::int n from public.share_sessions s join public.share_links l on l.id = s.link_id
                                     where l.list_id = $1 and l.status = 'active'`, [ids.list]);
    assert.equal(n, 5);
  });

  it('token de um link não alcança outra lista: nem outra lista ativa da mesma dona, nem de outra conta', async () => {
    const s = await sharedList(u.a);
    const other = await sharedList(u.a);
    const foreign = await sharedList(u.b);
    const before = [await snapshot(other.list), await snapshot(foreign.list)];
    for (const target of [other, foreign]) {
      const tries = [
        { op: 'item.create', id: randomUUID(), listId: target.list, name: 'Invasor', quantity: 1, unit: 'un' },
        { op: 'item.create', id: randomUUID(), listId: s.list, sectionId: target.section, name: 'Invasor', quantity: 1, unit: 'un' },
        { op: 'item.update', id: target.rice, checked: true },
        { op: 'item.update', id: s.rice, sectionId: target.section },
        { op: 'item.delete', id: target.beans },
      ];
      for (const op of tries) {
        const r = await sops(s.token, [op]);
        assert.equal(r.ok, false, esc(op));
        assert.equal(r.error.code, 'not_found', esc(op));
        assert.equal(r.error.opIndex, 0);
      }
      // Reusar o id de um item de outra lista no create: forbidden e o item não muda.
      const r = await sops(s.token, [{ op: 'item.create', id: target.rice, listId: s.list, name: 'Sequestro', quantity: 9, unit: 'un' }]);
      assert.equal(r.error.code, 'forbidden');
    }
    assert.deepEqual([await snapshot(other.list), await snapshot(foreign.list)], before);
  });

  test('[QA-38] senha provisória (must_change_password) do dono derruba as sessões do link, como o is_active_user', async () => {
    const owner = await createUser(db, `qa.temp.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.query('update public.profiles set must_change_password = true where id = $1', [owner]);
    // O próprio dono não lê nem escreve a lista agora (is_active_user = false)...
    const [{ n }] = await asUser(db, owner, (d) => rows(d, 'select count(*)::int n from public.list_items where list_id = $1', [s.list]));
    assert.equal(n, 0, 'premissa: o dono não vê a lista');
    // ...mas quem tem o link (que pode ter sido gerado por quem invadiu a conta) continua.
    assert.deepEqual(await read(s.token), EXPIRED, 'read');
    assert.deepEqual(await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]), EXPIRED, 'ops');
  });

  test('[QA-38] sessão morta por dono desativado continua morta depois que o admin reativa a conta', async () => {
    const owner = await createUser(db, `qa.reat.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [owner]);
    assert.deepEqual(await read(s.token), EXPIRED, 'premissa: desativado mata');
    await db.query(`update public.profiles set status = 'active', disabled_reason = null where id = $1`, [owner]);
    assert.deepEqual(await read(s.token), EXPIRED, 'a sessão "morta" voltou a valer');
  });
});

// ===========================================================================
describe('SHR-4 · apply_shared_ops', () => {
  it('ops fora do D4 (todas as conhecidas, variações de grafia) e formatos de lote inválidos: nada muda', async () => {
    const s = await sharedList(u.a);
    const before = await snapshot(s.list);
    const forbidden = [
      { op: 'list.update', id: s.list, limitCents: 0 }, { op: 'list.update', id: s.list, marketId: null },
      { op: 'list.delete', id: s.list }, { op: 'list.restore', id: s.list }, { op: 'list.create', id: randomUUID(), name: 'x', limitCents: 0 },
      { op: 'list.finalize', id: s.list, purchaseId: randomUUID(), reuse: false },
      { op: 'section.create', id: randomUUID(), listId: s.list, name: 'x' }, { op: 'section.update', id: s.section, name: 'x' },
      { op: 'section.delete', id: s.section }, { op: 'section.restore', id: s.section },
      { op: 'item.restore', id: s.rice }, { op: 'purchase.delete', id: randomUUID() }, { op: 'trash.empty' },
      { op: 'market.create', id: randomUUID(), name: 'x' }, { op: 'market.update', id: randomUUID(), name: 'x' }, { op: 'market.delete', id: randomUUID() },
      { op: 'share.create', id: randomUUID(), listId: s.list }, { op: 'share.cancel', listId: s.list },
    ];
    for (const op of forbidden) {
      // Uma op permitida antes: o lote inteiro é desfeito.
      const r = await sops(s.token, [{ op: 'item.update', id: s.beans, checked: true }, op]);
      assert.deepEqual(r.error, { code: 'forbidden', message: 'Pelo link só dá para incluir itens, alterar itens e mandar itens para a lixeira.', opIndex: 1 }, op.op);
    }
    for (const op of ['Item.Create', 'item.create ', 'item_create', 'item.upsert', 'item.update\u0007', '']) {
      const r = await sops(s.token, [{ op, id: s.rice }]);
      assert.equal(r.error.code, 'invalid_input', esc(op));
    }
    for (const bad of [{}, 'item.update', null, [], [[]], [null], Array.from({ length: 201 }, () => ({ op: 'item.update', id: s.rice }))]) {
      const r = await sops(s.token, bad);
      assert.equal(r.error.code, 'invalid_input', esc(bad).slice(0, 40));
    }
    assert.equal(await snapshot(s.list), before);
  });

  it('campos extras e forjados (owner_id, listId no update, position, shopper_*, deletedAt, checked no create) => invalid_input', async () => {
    const s = await sharedList(u.a);
    const before = await snapshot(s.list);
    const extras = [
      { op: 'item.update', id: s.rice, position: -1 }, { op: 'item.update', id: s.rice, listId: s.list },
      { op: 'item.update', id: s.rice, owner_id: u.b }, { op: 'item.update', id: s.rice, ownerId: u.b },
      { op: 'item.update', id: s.rice, shopper_marked: false }, { op: 'item.update', id: s.rice, shopperNickname: 'Dono' },
      { op: 'item.update', id: s.rice, shopper_session_id: null }, { op: 'item.update', id: s.rice, deletedAt: null },
      { op: 'item.update', id: s.rice, updatedAt: '2020-01-01' },
      { op: 'item.create', id: randomUUID(), listId: s.list, name: 'x', quantity: 1, unit: 'un', checked: true },
      { op: 'item.create', id: randomUUID(), listId: s.list, name: 'x', quantity: 1, unit: 'un', ownerId: u.b },
      { op: 'item.delete', id: s.rice, permanent: true },
    ];
    for (const op of extras) assert.equal((await sops(s.token, [op])).error.code, 'invalid_input', esc(op));
    assert.equal(await snapshot(s.list), before);
    // Tipos errados.
    for (const op of [
      { op: 'item.update', id: s.rice, checked: 'true' }, { op: 'item.update', id: s.rice, priceCents: 1.5 },
      { op: 'item.update', id: s.rice, priceCents: 100000000 }, { op: 'item.update', id: s.rice, priceCents: -1 },
      { op: 'item.update', id: s.rice, quantity: 0 }, { op: 'item.update', id: s.rice, unit: 'tonelada' },
      { op: 'item.update', id: s.rice, name: '' }, { op: 'item.update', id: s.rice, name: 'x'.repeat(81) },
      { op: 'item.update', id: `${s.rice} ` }, { op: 'item.update', id: { a: 1 } },
    ]) assert.equal((await sops(s.token, [op])).error.code, 'invalid_input', esc(op));
    assert.equal(await snapshot(s.list), before);
  });

  it('lixeira: o comprador não altera nem restaura item da lixeira; create com o id dele não o traz de volta; sublista na lixeira some', async () => {
    const s = await sharedList(u.a);
    const gone = randomUUID();
    await ok(u.a, [{ op: 'item.create', id: gone, listId: s.list, name: 'Lixo', quantity: 1, unit: 'un' }, { op: 'item.delete', id: gone }]);
    assert.equal((await sops(s.token, [{ op: 'item.update', id: gone, checked: true }])).error.code, 'not_found');
    assert.equal((await sops(s.token, [{ op: 'item.restore', id: gone }])).error.code, 'forbidden');
    assert.equal((await sops(s.token, [{ op: 'item.create', id: gone, listId: s.list, name: 'Volta', quantity: 1, unit: 'un' }])).ok, true, 'idempotente');
    const [it1] = await rows(db, 'select name, deleted_at is not null as trashed, shopper_marked from public.list_items where id = $1', [gone]);
    assert.deepEqual(it1, { name: 'Lixo', trashed: true, shopper_marked: false }, 'create não restaura nem renomeia');
    assert.equal((await sops(s.token, [{ op: 'item.delete', id: gone }])).ok, true, 'já na lixeira => nada');
    // Sublista na lixeira (com os itens dela).
    await ok(u.a, [{ op: 'section.delete', id: s.section }]);
    assert.equal((await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }])).error.code, 'not_found');
    assert.equal((await sops(s.token, [{ op: 'item.update', id: s.beans, sectionId: s.section }])).error.code, 'not_found');
    assert.equal((await sops(s.token, [{ op: 'item.create', id: randomUUID(), listId: s.list, sectionId: s.section, name: 'x', quantity: 1, unit: 'un' }])).error.code, 'not_found');
    const r = await read(s.token);
    assert.deepEqual(r.sections, []);
    assert.deepEqual(r.items.map((/** @type {any} */ i) => i.name), ['Feijão']);
  });

  it('tetos: 200 ops passam e 201 não; 300 itens na lista contando a lixeira; 5000 na conta do dono; 60 lotes/min por sessão', async () => {
    const s = await sharedList(u.a);
    const mk = (/** @type {number} */ n) => Array.from({ length: n }, (_, i) => ({ op: 'item.create', id: randomUUID(), listId: s.list, name: `Item ${i}`, quantity: 1, unit: 'un' }));
    assert.equal((await sops(s.token, mk(200))).ok, true);
    // 202 itens; apagar 98 pelo link ainda conta (lixeira).
    const all = (await read(s.token)).items.map((/** @type {any} */ i) => i.id);
    assert.equal((await sops(s.token, all.slice(0, 98).map((/** @type {string} */ id) => ({ op: 'item.delete', id })))).ok, true);
    const r = await sops(s.token, mk(99));
    assert.deepEqual([r.error.code, r.error.opIndex], ['limit_reached', 98]);
    const [{ n }] = await rows(db, 'select count(*)::int n from public.list_items where list_id = $1', [s.list]);
    assert.equal(n, 202, 'lote desfeito');
    // 60 lotes/min por sessão: o 61º é recusado e o lote não aplica.
    await resetShareRate();
    for (let i = 0; i < 60; i++) await svc('select public.share_ops($1, $2::jsonb) as r', [h(s.token), JSON.stringify([{ op: 'item.update', id: s.beans, checked: i % 2 === 0 }])]);
    const last = await svc('select public.share_ops($1, $2::jsonb) as r', [h(s.token), JSON.stringify([{ op: 'item.update', id: s.beans, name: 'Não' }])]);
    assert.equal(last.error.code, 'rate_limited');
    const [b] = await rows(db, 'select name from public.list_items where id = $1', [s.beans]);
    assert.equal(b.name, 'Feijão');
    await resetShareRate();
  });

  it('apelido com HTML/controle: fica como texto literal (o front PRECISA escapar); U+202E e afins saem', async () => {
    const ids = await newList(u.a);
    const code = await share(u.a, ids.list);
    const xss = '<img src=x onerror=alert(1)>';
    const ox = await open(code, xss);
    assert.equal(ox.r.ok, true, '28 caracteres cabem');
    const [{ nickname: nx }] = await rows(db, 'select nickname from public.share_sessions where session_hash = decode($1, \'hex\')', [h(ox.token)]);
    assert.equal(nx, xss, 'guardado literal');
    await leave(ox.token);
    assert.equal((await open(code, '<script>alert(1)</script>//////')).r.error.code, 'invalid_input', '31 caracteres');
    const nick = '<b>x</b>"\'&\u0007\u0085';
    const o = await open(code, nick);
    assert.equal(o.r.ok, true, esc(o.r));
    assert.equal((await sops(o.token, [{ op: 'item.update', id: ids.rice, checked: true }])).ok, true);
    const [row] = await rows(db, 'select shopper_nickname from public.list_items where id = $1', [ids.rice]);
    assert.equal(row.shopper_nickname, '<b>x</b>"\'&', 'texto literal, controles C0/C1 tirados nas pontas');
    const [st] = await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [ids.list]));
    assert.ok(st.r.devices.some((/** @type {any} */ d) => d.nickname === '<b>x</b>"\'&'));
    for (const bidi of ['\u202e', '\u202d', '\u2066', '\u2067', '\u2068', '\u2069', '\u200e', '\u200f', '\u200b', '\ufeff', '\u00ad']) {
      await leave(o.token);
      const p = await open(code, `Ana${bidi}lia`);
      const [{ nickname }] = await rows(db, 'select nickname from public.share_sessions where session_hash = decode($1, \'hex\')', [h(p.token)]);
      assert.equal(nickname, 'Analia', esc(bidi));
      await leave(p.token);
    }
  });

  test('[QA-39] nome de item escrito pelo comprador e apelido não levam marcas de direção do texto (U+202A-202E, U+2066-2069, U+200E/200F, U+061C)', async () => {
    const s = await sharedList(u.a);
    const bad = [];
    for (const mark of ['\u202e', '\u2066', '\u200f', '\u061c']) {
      const id = randomUUID();
      const r = await sops(s.token, [{ op: 'item.create', id, listId: s.list, name: `Arroz${mark} 5kg`, quantity: 1, unit: 'un' }]);
      assert.equal(r.ok, true);
      const [{ name }] = await rows(db, 'select name from public.list_items where id = $1', [id]);
      if (name !== 'Arroz 5kg') bad.push(`item ${esc(name)}`);
    }
    await leave(s.token);
    const o = await open(s.code, 'Ana\u061cMaria');
    const [{ nickname }] = await rows(db, 'select nickname from public.share_sessions where session_hash = decode($1, \'hex\')', [h(o.token)]);
    if (nickname !== 'AnaMaria') bad.push(`apelido ${esc(nickname)}`);
    assert.deepEqual(bad, [], bad.join(' | '));
  });
});

// ===========================================================================
describe('SHR-5 · dono', () => {
  it('share.create/cancel/status de lista alheia: not_found / nada / null; o link alheio segue ativo', async () => {
    const theirs = await sharedList(u.b);
    assert.equal((await apply(u.a, [{ op: 'share.create', id: randomUUID(), listId: theirs.list }])).error.code, 'not_found');
    assert.deepEqual(await apply(u.a, [{ op: 'share.cancel', listId: theirs.list }]), { ok: true, applied: 1 });
    const [st] = await asUser(db, u.a, (d) => rows(d, 'select public.share_status($1) as r', [theirs.list]));
    assert.equal(st.r, null);
    assert.equal((await read(theirs.token)).ok, true, 'o link da outra conta continua valendo');
    // Id de link já usado por outra conta: forbidden, sem revelar nada além disso.
    const [{ id }] = await rows(db, 'select id from public.share_links where list_id = $1 and status = $2', [theirs.list, 'active']);
    const mine = await newList(u.a);
    const r = await apply(u.a, [{ op: 'share.create', id, listId: mine.list }]);
    assert.equal(r.error.code, 'forbidden');
    assert.equal((await read(theirs.token)).ok, true);
  });

  it('app_private.share_close(uuid, boolean) (invoker, executável por authenticated) NÃO cancela link de outra conta, nem com o marcador ligado', async () => {
    const theirs = await sharedList(u.b);
    const n = await as(db, { role: 'authenticated', sub: u.a }, async (d) => {
      await d.query(`select set_config('equilibrio.list_ops', 'on', false)`);
      try {
        const out = [];
        for (const fin of [false, true]) out.push((await rows(d, 'select app_private.share_close($1, $2) as n', [theirs.list, fin]))[0].n);
        return out;
      } finally {
        await d.query(`select set_config('equilibrio.list_ops', '', false)`);
      }
    });
    assert.deepEqual(n, [0, 0]);
    assert.equal((await read(theirs.token)).ok, true);
    // anon não executa; sem o marcador, o dono não consegue nem no próprio link (share_guard).
    await assert.rejects(asAnon(db, (d) => d.query('select app_private.share_close($1, false)', [theirs.list])), /permission denied/);
    const mine = await sharedList(u.a);
    await assert.rejects(asUser(db, u.a, (d) => d.query('select app_private.share_close($1, false)', [mine.list])), /escrita direta/);
    assert.equal((await read(mine.token)).ok, true);
    // share_new_code direto não serve para nada sem a RPC (e não é exposto: schema app_private fora do PostgREST).
    const cfg = readFileSync(join(root, 'supabase/config.toml'), 'utf8');
    assert.match(cfg, /^schemas = \["public"\]$/m);
  });

  it('20 links por dia: o 21º é recusado SEM cancelar o link ativo; a ponte do limite só conta a própria conta', async () => {
    const owner = await createUser(db, `qa.lim.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await newList(owner);
    let code = '';
    for (let i = 0; i < 20; i++) {
      const r = await apply(owner, [{ op: 'share.create', id: randomUUID(), listId: s.list }]);
      assert.equal(r.ok, true, `${i}: ${esc(r)}`);
      code = r.shareCode;
    }
    const o = await open(code);
    assert.equal(o.r.ok, true);
    const r21 = await apply(owner, [{ op: 'share.create', id: randomUUID(), listId: s.list }]);
    assert.deepEqual(r21.error, { code: 'limit_reached', message: 'Você já gerou 20 links hoje. Tente de novo amanhã.', opIndex: 0 });
    assert.equal((await read(o.token)).ok, true, 'o link ativo continua');
    const [{ hits }] = await rows(db, `select hits from public.rate_limits where bucket = 'share_create' and key = $1`, [owner]);
    assert.equal(hits, 20, 'o recusado não conta');
    // A ponte chamada direto por outra conta não mexe na contagem desta.
    await asUser(db, u.b, (d) => d.query('select app_private.share_create_rate_hit()'));
    const [{ hits: h2 }] = await rows(db, `select hits from public.rate_limits where bucket = 'share_create' and key = $1`, [owner]);
    assert.equal(h2, 20);
    await db.query(`delete from public.rate_limits where bucket = 'share_create'`);
  });

  it('o dono não forja marca nem validade: campos extras recusados; escrita direta barrada; marca some na edição do dono', async () => {
    const s = await sharedList(u.a);
    assert.equal((await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }])).ok, true);
    for (const op of [
      { op: 'item.update', id: s.beans, shopperMarked: true }, { op: 'item.update', id: s.beans, shopperNickname: 'Ana' },
      { op: 'item.create', id: randomUUID(), listId: s.list, name: 'x', quantity: 1, unit: 'un', shopperMarked: true },
      { op: 'share.create', id: randomUUID(), listId: s.list, expiresAt: '2099-01-01T00:00:00Z' },
      { op: 'share.cancel', listId: s.list, status: 'active' },
    ]) assert.equal((await apply(u.a, [op])).error.code, 'invalid_input', esc(op));
    // Escrita direta pelo PostgREST: barrada em list_items e share_links (nem com list_ops desligado).
    await assert.rejects(asUser(db, u.a, (d) => d.query('update public.list_items set shopper_marked = true, shopper_nickname = $2 where id = $1', [s.beans, 'Forja'])), /escrita direta|permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`update public.share_links set status = 'active' where list_id = $1`, [s.list])), /escrita direta|permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`update public.share_links set expires_at = now() + interval '1 year' where list_id = $1`, [s.list])), /permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`insert into public.share_sessions (link_id, owner_id, session_hash) select id, owner_id, decode(repeat('ab', 32), 'hex') from public.share_links where list_id = $1`, [s.list])), /permission denied/);
    await assert.rejects(asUser(db, u.a, (d) => d.query(`delete from public.share_links where list_id = $1`, [s.list])), /permission denied/);
    // Marcador ligado à mão pelo dono (os dois): a trigger ainda tira a marca (current_user = authenticated).
    await as(db, { role: 'authenticated', sub: u.a }, async (d) => {
      await d.query(`select set_config('equilibrio.list_ops', 'on', false), set_config('equilibrio.shared_ops', 'on', false)`);
      try {
        await d.query('update public.list_items set shopper_marked = true, shopper_nickname = $2, shopper_session_id = null where id = $1', [s.beans, 'Forja']);
      } finally {
        await d.query(`select set_config('equilibrio.list_ops', '', false), set_config('equilibrio.shared_ops', '', false)`);
      }
    });
    const [b] = await rows(db, 'select shopper_marked, shopper_nickname from public.list_items where id = $1', [s.beans]);
    assert.deepEqual(b, { shopper_marked: false, shopper_nickname: null });
    await ok(u.a, [{ op: 'item.update', id: s.rice, name: 'Arroz integral' }]);
    const [r] = await rows(db, 'select shopper_marked, shopper_nickname, shopper_session_id from public.list_items where id = $1', [s.rice]);
    assert.deepEqual(r, { shopper_marked: false, shopper_nickname: null, shopper_session_id: null });
  });
});

// ===========================================================================
describe('SHR-6 · isolamento: admin, conta inativa e outra conta', () => {
  it('não veem link, sessão, apelido nem marca; share_status recusa conta inativa', async () => {
    const s = await sharedList(u.a, 'Segredo');
    assert.equal((await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }])).ok, true);
    const pend = await createUser(db, `qa.pend.${randomUUID().slice(0, 6)}`, { status: 'pending' });
    const temp = await createUser(db, `qa.tmp.${randomUUID().slice(0, 6)}`, { status: 'active' });
    await db.query('update public.profiles set must_change_password = true where id = $1', [temp]);
    const stranger = await createUser(db, `qa.estr.${randomUUID().slice(0, 6)}`, { status: 'active' });
    for (const who of [u.admin, stranger, pend, temp]) {
      const [x] = await asUser(db, who, (d) => rows(d, `
        select (select count(*)::int from public.share_links) links,
               (select count(*)::int from public.share_sessions) sessions,
               (select count(*)::int from public.list_items where shopper_marked) marked`));
      assert.deepEqual(x, { links: 0, sessions: 0, marked: 0 }, who);
      // Embutido do PostgREST pelo FK list_items -> share_sessions também cai no RLS.
      const emb = await asUser(db, who, (d) => rows(d, `select s.nickname from public.list_items i join public.share_sessions s on s.id = i.shopper_session_id`));
      assert.deepEqual(emb, []);
    }
    for (const who of [pend, temp]) {
      await assert.rejects(asUser(db, who, (d) => d.query('select public.share_status($1)', [s.list])), /conta sem acesso/);
    }
    const [adm] = await asUser(db, u.admin, (d) => rows(d, 'select public.share_status($1) as r', [s.list]));
    assert.equal(adm.r, null);
    // Ninguém do PostgREST lê os hashes, nem o dono, nem service_role.
    for (const role of /** @type {const} */ (['authenticated', 'service_role'])) {
      await assert.rejects(as(db, { role, sub: u.a }, (d) => d.query('select token_hash from public.share_links')), /permission denied/);
      await assert.rejects(as(db, { role, sub: u.a }, (d) => d.query('select session_hash from public.share_sessions')), /permission denied/);
      await assert.rejects(as(db, { role, sub: u.a }, (d) => d.query('select * from public.share_links')), /permission denied/);
    }
    await assert.rejects(asAnon(db, (d) => d.query('select id from public.share_links')), /permission denied/);
  });
});

// ===========================================================================
describe('SHR-7 · retenção (D11)', () => {
  it('link velho fechado há > 24 h e link novo ativo na mesma lista: só o apelido do velho sai; a marca fica; a sessão nova segue', async () => {
    const ids = await newList(u.a);
    const old = await open(await share(u.a, ids.list), 'Velho');
    assert.equal((await sops(old.token, [{ op: 'item.update', id: ids.rice, checked: true }])).ok, true);
    const fresh = await open(await share(u.a, ids.list), 'Novo'); // cancela o velho
    assert.equal((await sops(fresh.token, [{ op: 'item.update', id: ids.beans, checked: true }])).ok, true);
    const nick = async () => Object.fromEntries((await rows(db, 'select id, shopper_nickname n, shopper_marked m from public.list_items where list_id = $1', [ids.list])).map((r) => [r.id, [r.n, r.m]]));
    await db.query('select public.job_purge_share_links()');
    assert.deepEqual((await nick())[ids.rice], ['Velho', true], 'menos de 24 h: nada sai');
    await ageClosedLinks('25 hours');
    await db.query('select public.job_purge_share_links()');
    const after = await nick();
    assert.deepEqual(after[ids.rice], [null, true], 'apelido do link velho sai, a marca fica');
    assert.deepEqual(after[ids.beans], ['Novo', true], 'apelido do link ativo fica');
    assert.equal((await read(fresh.token)).ok, true, 'sessão do link novo segue');
    const [{ n }] = await rows(db, 'select count(*)::int n from public.share_links where list_id = $1', [ids.list]);
    assert.equal(n, 1, 'link velho apagado (sessões em cascata)');
    // Idempotente.
    await db.query('select public.job_purge_share_links()');
    assert.deepEqual(await nick(), after);
  });

  it('link vencido pela data vira expired na rotina e sai 24 h depois; a rotina não é executável por clientes', async () => {
    const s = await sharedList(u.a, 'Data');
    await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]);
    await expireByTime(s.list, '2 days');
    await db.query('select public.job_purge_share_links()');
    const [{ n }] = await rows(db, 'select count(*)::int n from public.share_links where list_id = $1', [s.list]);
    assert.equal(n, 0, 'vencido há 2 dias: marcado expired e apagado na mesma rodada');
    const [it1] = await rows(db, 'select shopper_nickname, shopper_marked, shopper_session_id from public.list_items where id = $1', [s.rice]);
    assert.deepEqual(it1, { shopper_nickname: null, shopper_marked: true, shopper_session_id: null });
    for (const role of /** @type {const} */ (['anon', 'authenticated', 'service_role'])) {
      await assert.rejects(as(db, { role, sub: u.a }, (d) => d.query('select public.job_purge_share_links()')), /permission denied/, role);
    }
  });
});

// ===========================================================================
describe('SHR-8 · conta: exportação e exclusão', () => {
  it('export_lists: shareLinks e marcas, sem hash, sem código, sem token e sem os apelidos das sessões', async () => {
    const owner = await createUser(db, `qa.exp.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner, 'SoNaSessao');
    const r = await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]);
    assert.equal(r.ok, true);
    const ex = (await asService(db, (d) => rows(d, 'select public.export_lists($1) as r', [owner])))[0].r;
    const text = JSON.stringify(ex);
    const [{ hb }] = await rows(db, `select encode(token_hash, 'base64') hb from public.share_links where list_id = $1`, [s.list]);
    for (const n of [s.code, s.token, h(s.code), h(s.token), hb, 'token', 'hash', 'session_hash']) assert.ok(!text.includes(n), n);
    assert.equal(ex.shareLinks.length, 1);
    assert.deepEqual(Object.keys(ex.shareLinks[0]).sort(), ['cancelledAt', 'createdAt', 'expiredAt', 'expiresAt', 'id', 'listId', 'sessions', 'status']);
    assert.equal(ex.shareLinks[0].sessions, 1);
    const item = ex.lists[0].items.find((/** @type {any} */ i) => i.id === s.rice);
    assert.deepEqual([item.shopperMarked, item.shopperNickname], [true, 'SoNaSessao']);
    assert.ok(!('shopperSessionId' in item));
    // Outra conta não exporta os dados desta (a função só roda como service_role com o id do token).
    await assert.rejects(asUser(db, u.b, (d) => d.query('select public.export_lists($1)', [owner])), /permission denied/);
  });

  it('excluir a conta apaga links e sessões; o token do comprador morre; nada sobra com o id da conta', async () => {
    const owner = await createUser(db, `qa.del.${randomUUID().slice(0, 6)}`, { status: 'active' });
    const s = await sharedList(owner);
    const s2 = await sharedList(owner);
    await sops(s.token, [{ op: 'item.update', id: s.rice, checked: true }]);
    await db.query('delete from auth.users where id = $1', [owner]);
    for (const t of ['share_links', 'share_sessions', 'shopping_lists', 'list_items']) {
      const [{ n }] = await rows(db, `select count(*)::int n from public.${t} where owner_id = $1`, [owner]);
      assert.equal(n, 0, t);
    }
    assert.deepEqual(await read(s.token), EXPIRED);
    assert.deepEqual(await read(s2.token), EXPIRED);
    assert.deepEqual((await open(s.code)).r, EXPIRED);
    await resetShareRate();
  });
});

// ===========================================================================
describe('SHR-9 · grants e exposição', () => {
  it('funções da 0017 e da 0018: matriz exata de EXECUTE; nenhuma com EXECUTE para PUBLIC; definers com search_path vazio', async () => {
    const fns = await rows(db, `
      select n.nspname || '.' || p.proname f, p.prosecdef d, p.proconfig cfg,
             p.proacl is null as default_acl,
             exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub,
             has_function_privilege('anon', p.oid, 'execute') anon,
             has_function_privilege('authenticated', p.oid, 'execute') authd,
             has_function_privilege('service_role', p.oid, 'execute') svc
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'app_private') and (p.proname like 'share%' or p.proname in ('apply_shared_ops', 'list_items_shopper_guard', 'job_purge_share_links', 'export_lists', 'apply_list_ops'))
       order by 1`);
    const m = Object.fromEntries(fns.map((f) => [f.f, `${f.anon ? 'A' : '-'}${f.authd ? 'U' : '-'}${f.svc ? 'S' : '-'}${f.d ? ' definer' : ''}`]));
    assert.deepEqual(m, {
      'app_private.apply_shared_ops': '--S definer',
      'app_private.share_cancel_owner_links': '--- definer', // 0018 (QA-38): só os triggers
      'app_private.share_close': '-U-',
      'app_private.share_create_rate_hit': '-U- definer',
      'app_private.share_hash': '---',
      'app_private.share_leave': '--S definer',
      'app_private.share_new_code': '-U-',
      'app_private.share_open': '--S definer',
      'app_private.share_read': '--S definer',
      'app_private.share_session_lookup': '--- definer',
      'public.apply_list_ops': '-U-',
      'public.export_lists': '--S',
      'public.job_purge_share_links': '---',
      'public.list_items_shopper_guard': '---',
      'public.share_auth_password_cancel_links': '--- definer', // 0018 (QA-38): trigger em auth.users
      'public.share_guard': '---',
      'public.share_leave': '--S',
      'public.share_open': '--S',
      'public.share_ops': '--S',
      'public.share_profiles_cancel_links': '--- definer', // 0018 (QA-38): trigger em profiles
      'public.share_read': '--S',
      'public.share_status': '-U-',
    });
    for (const f of fns) {
      assert.equal(f.pub, false, `${f.f}: EXECUTE para PUBLIC`);
      assert.equal(f.default_acl, false, `${f.f}: ACL padrão`);
      assert.deepEqual(f.cfg, ['search_path=""'], f.f);
    }
    // Padrão global da 0013: nenhuma função do public/app_private com EXECUTE para PUBLIC.
    const pub = await rows(db, `
      select n.nspname || '.' || p.proname f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        left join pg_depend e on e.objid = p.oid and e.deptype = 'e'
       where n.nspname in ('public', 'app_private') and e.objid is null
         and exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE')`);
    assert.deepEqual(pub.map((r) => r.f), []);
  });

  it('tabelas novas: colunas por papel; hash sem grant para ninguém; anon sem nada', async () => {
    const cols = await rows(db, `
      select table_name t, grantee g, privilege_type p, string_agg(column_name, ',' order by column_name) c
        from information_schema.column_privileges
       where table_schema = 'public' and table_name in ('share_links', 'share_sessions') and grantee in ('anon', 'authenticated', 'service_role', 'PUBLIC')
       group by 1, 2, 3 order by 1, 2, 3`);
    const m = Object.fromEntries(cols.map((r) => [`${r.t}:${r.g}:${r.p}`, r.c]));
    assert.deepEqual(m, {
      'share_links:authenticated:INSERT': 'expires_at,id,list_id,owner_id,token_hash',
      'share_links:authenticated:SELECT': 'cancelled_at,created_at,expired_at,expires_at,id,list_id,owner_id,status',
      'share_links:authenticated:UPDATE': 'cancelled_at,expired_at,status',
      'share_links:service_role:SELECT': 'cancelled_at,created_at,expired_at,expires_at,id,list_id,owner_id,status',
      'share_sessions:authenticated:SELECT': 'created_at,id,last_seen_at,link_id,nickname,owner_id',
      'share_sessions:service_role:SELECT': 'created_at,id,last_seen_at,link_id,nickname,owner_id',
    });
    const [rls] = await rows(db, `select bool_and(relrowsecurity) r from pg_class where oid in ('public.share_links'::regclass, 'public.share_sessions'::regclass)`);
    assert.equal(rls.r, true);
    const pol = await rows(db, `select tablename, policyname, cmd, roles::text, coalesce(qual, '') || coalesce(with_check, '') q from pg_policies where tablename in ('share_links', 'share_sessions') order by 1, 2`);
    for (const p of pol) {
      assert.equal(p.roles, '{authenticated}', p.policyname);
      assert.match(p.q, /owner_id = \( SELECT auth\.uid\(\)/, p.policyname);
      assert.match(p.q, /is_active_user/, p.policyname);
      assert.doesNotMatch(p.q, /is_admin/, p.policyname);
    }
    assert.deepEqual(pol.map((p) => `${p.tablename}:${p.cmd}`), ['share_links:INSERT', 'share_links:SELECT', 'share_links:UPDATE', 'share_sessions:SELECT']);
  });
});

// ===========================================================================
describe('SHR-10 · Edge Function share', () => {
  /** @type {Awaited<ReturnType<typeof setupEdge>>} */
  let e;
  let ipSeq = 0;
  const ip = () => `198.18.40.${++ipSeq}`;
  test('preparação', async () => { e = await setupEdge(); });

  it('verify_jwt=false: a share está entre as funções sem verificação do gateway e usa o corpo de 128 KiB; o JWT de conta é ignorado', async () => {
    const cfg = readFileSync(join(root, 'supabase/config.toml'), 'utf8');
    const off = [...cfg.matchAll(/\[functions\.([a-z]+)\]\s*\nverify_jwt = false/g)].map((x) => x[1]);
    assert.deepEqual(off.sort(), ['account', 'admin', 'contact', 'login', 'register', 'share'], 'função nova sem verificação do gateway: revise');
    const idx = readFileSync(join(root, 'supabase/functions/share/index.ts'), 'utf8');
    assert.match(idx, /serveDeno\(share, \{ maxBodyBytes: SHARE_MAX_BODY_BYTES \}\)/);
    assert.equal(SHARE_MAX_BODY_BYTES, 128 * 1024);
    // JWT de uma conta ativa NÃO vira sessão de comprador.
    const a = await e.seedUser('qa.jwt');
    const tok = await e.tokenFor('qa.jwt');
    const s = await e.newShare(a);
    const r = await e.call('share', { action: 'ops', ops: [{ op: 'item.update', id: s.itemId, checked: true }] }, { token: tok, ip: ip() });
    assert.equal(r.status, 410);
    assert.deepEqual(r.json, { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.', opIndex: null } });
  });

  it('CORS: origem permitida recebe os cabeçalhos (sem credenciais); outra origem => 403 forbidden no preflight e no POST', async () => {
    const pre = await e.call('share', null, { method: 'OPTIONS', ip: ip() });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), ORIGIN);
    assert.equal(pre.headers.get('access-control-allow-credentials'), null);
    assert.equal(pre.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
    for (const origin of ['https://evil.example', 'null', `${ORIGIN}.evil.example`, ORIGIN.replace('https', 'http')]) {
      const p = await e.call('share', null, { method: 'OPTIONS', origin, ip: ip() });
      assert.equal(p.status, 403, origin);
      assert.equal(p.headers.get('access-control-allow-origin'), null, origin);
      const r = await e.call('share', { action: 'open', code: 'x', accept18: true, acceptTerms: true }, { origin, ip: ip() });
      assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden'], origin);
    }
  });

  it('cabeçalhos de segurança em sucesso e erro; método/conteúdo/JSON inválidos sem eco; ação desconhecida', async () => {
    const outs = [
      await e.call('share', { action: 'read', sessionToken: newToken() }, { ip: ip() }),
      await e.call('share', null, { method: 'GET', ip: ip() }),
      await e.call('share', null, { raw: '{"action":', ip: ip() }),
      await e.call('share', null, { raw: 'x', contentType: 'text/plain', ip: ip() }),
      await e.call('share', { action: 'OPEN' }, { ip: ip() }),
      await e.call('share', ['open'], { ip: ip() }),
    ];
    for (const r of outs) {
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.match(r.headers.get('content-security-policy') ?? '', /default-src 'none'/);
      assert.equal(r.json.ok, false);
      assert.doesNotMatch(JSON.stringify(r.json), /stack|PGRST|sql|postgres|rpc|Error:/i);
    }
    assert.deepEqual(outs.map((r) => r.json.error.code), ['share_expired', 'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input', 'invalid_input']);
  });

  it('tamanho do corpo: até 128 KiB passa; 1 byte a mais => 400 sem chegar ao banco', async () => {
    const calls0 = e.fake.state.calls.length;
    const base = JSON.stringify({ action: 'read', sessionToken: newToken(), pad: '' });
    const fill = (/** @type {number} */ n) => JSON.stringify({ action: 'read', sessionToken: newToken(), pad: 'x'.repeat(n - base.length) });
    const okBody = fill(SHARE_MAX_BODY_BYTES);
    assert.equal(Buffer.byteLength(okBody), SHARE_MAX_BODY_BYTES);
    assert.equal((await e.call('share', null, { raw: okBody, ip: ip() })).status, 410);
    const big = fill(SHARE_MAX_BODY_BYTES + 1);
    const r = await e.call('share', null, { raw: big, ip: ip() });
    assert.deepEqual([r.status, r.json.error.code, r.json.error.message], [400, 'invalid_input', 'Dados grandes demais.']);
    // Multibyte: o limite é em bytes, não em caracteres.
    const multi = JSON.stringify({ action: 'read', sessionToken: newToken(), pad: 'é'.repeat(SHARE_MAX_BODY_BYTES / 2) });
    assert.equal((await e.call('share', null, { raw: multi, ip: ip() })).status, 400);
    const used = e.fake.state.calls.slice(calls0).filter((c) => /rpc\/share_read/.test(String(c))).length;
    assert.ok(used <= 1, 'só o corpo dentro do limite chega ao banco');
  });

  it('erros de op: envelope com opIndex; open/read/leave sem opIndex; mensagens do banco são as do contrato', async () => {
    const a = await e.seedUser('qa.env');
    const s = await e.newShare(a);
    const o = await e.call('share', { action: 'open', code: s.code, accept18: true, acceptTerms: true }, { ip: ip() });
    const tok = o.json.data.sessionToken;
    const r = await e.call('share', { action: 'ops', sessionToken: tok, ops: [{ op: 'item.update', id: s.itemId, checked: true }, { op: 'trash.empty' }] }, { ip: ip() });
    assert.deepEqual([r.status, r.json.error.code, r.json.error.opIndex], [403, 'forbidden', 1]);
    const r2 = await e.call('share', { action: 'ops', sessionToken: tok, ops: 'x' }, { ip: ip() });
    assert.deepEqual([r2.status, r2.json.error.opIndex], [400, null]);
    for (const action of ['read', 'leave']) {
      const x = await e.call('share', { action, sessionToken: 'curto' }, { ip: ip() });
      assert.deepEqual(x.json, { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.' } }, action);
    }
    const x = await e.call('share', { action: 'open', code: s.code, accept18: false, acceptTerms: true }, { ip: ip() });
    assert.equal('opIndex' in x.json.error, false);
  });

  test('[QA-40] op com \\u0000 ou surrogate solto num texto => invalid_input com opIndex (determinístico), não internal 500 (a fila do comprador trataria como "tentar de novo")', async () => {
    const a = await e.seedUser('qa.nul');
    const s = await e.newShare(a);
    const o = await e.call('share', { action: 'open', code: s.code, accept18: true, acceptTerms: true }, { ip: ip() });
    const tok = o.json.data.sessionToken;
    const got = [];
    for (const name of ['Leite\u0000', 'Leite\ud800']) {
      const r = await e.call('share', { action: 'ops', sessionToken: tok, ops: [
        { op: 'item.update', id: s.itemId, checked: true },
        { op: 'item.create', id: randomUUID(), listId: s.listId, name, quantity: 1, unit: 'un' },
      ] }, { ip: ip() });
      got.push(`${r.status} ${r.json.error?.code} ${r.json.error?.opIndex}`);
    }
    assert.deepEqual(got, ['400 invalid_input 1', '400 invalid_input 1'], got.join(' | '));
  });

  it('o internal da op envenenada não vaza detalhe nem o token no log (hoje: só "HTTP 400 PGRST")', async () => {
    const a = await e.seedUser('qa.log');
    const s = await e.newShare(a);
    const o = await e.call('share', { action: 'open', code: s.code, accept18: true, acceptTerms: true }, { ip: ip() });
    const tok = o.json.data.sessionToken;
    const n0 = e.logs.length;
    const r = await e.call('share', { action: 'ops', sessionToken: tok, ops: [{ op: 'item.create', id: randomUUID(), listId: s.listId, name: 'a\u0000', quantity: 1, unit: 'un' }] }, { ip: ip() });
    if (r.status === 500) {
      assert.deepEqual(r.json, { ok: false, error: { code: 'internal', message: 'Algo deu errado. Tente de novo em instantes.' } });
      const logs = e.logs.slice(n0).join('\n');
      for (const n of [tok, h(tok), s.code, 'Leite', 'a\u0000']) assert.ok(!logs.includes(n), esc(n));
    }
    assert.equal(ANON_KEY.length > 0, true);
  });
});
