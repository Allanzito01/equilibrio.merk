// @ts-check
// Testes ADVERSARIAIS da Parte 2 (listas): isolamento, bypass da RPC apply_list_ops,
// tetos, custo de um lote e integridade (arredondamento banco = front, retrato da
// compra, cascata da lixeira). PGlite + as migrations reais. Relatório: docs/reviews/p2.md.
//
// `finding('QA-xx', …)` = achado ABERTO: o teste roda e confere o comportamento
// ESPERADO; enquanto o achado existir aparece como "# TODO QA-xx ABERTO" sem quebrar
// o `npm test` (ver support/finding.mjs). Corrigido, troque por `test(...)`.
// QA-18, QA-19 e QA-21 foram corrigidos na migration 0013 e viraram testes normais.
//
// Node 18: `describe` não aceita função async; a preparação fica em `before`.
import { before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { as, asUser, createDb, createUser, resetListOpsRate, rows } from '../../supabase/tests/support/db.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TABLES = ['shopping_lists', 'list_sections', 'list_items', 'purchases'];

/** @type {import('@electric-sql/pglite').PGlite} */
let db;

/** @param {string} who @param {unknown} ops */
async function apply(who, ops) {
  // O limite de 60 lotes/min (QA-18) é zerado aqui: estes testes fazem muitas
  // chamadas seguidas com a mesma conta. O limite tem teste próprio (LST-3).
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}

/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  const r = await apply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
}

/** @param {any} r @param {string} code */
function err(r, code) {
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.equal(r.error.code, code, JSON.stringify(r));
}

/** Linha lida como superusuário (fora do RLS). @param {string} table @param {string} id */
const row = async (table, id) => (await rows(db, `select * from public.${table} where id = $1`, [id]))[0];

/** Lista com 1 sublista, 1 item na sublista e 1 solto. @param {string} who */
async function seed(who) {
  const ids = { list: randomUUID(), section: randomUUID(), item: randomUUID(), loose: randomUUID() };
  await ok(who, [
    { op: 'list.create', id: ids.list, name: 'Mercado' },
    { op: 'section.create', id: ids.section, listId: ids.list, name: 'Hortifruti' },
    { op: 'item.create', id: ids.item, listId: ids.list, sectionId: ids.section, name: 'Tomate', quantity: 1.5, unit: 'kg', priceCents: 899 },
    { op: 'item.create', id: ids.loose, listId: ids.list, name: 'Arroz', quantity: 2, unit: 'pacote', priceCents: 2590 },
  ]);
  return ids;
}

db = await createDb();

// ---------------------------------------------------------------------------
describe('LST-1 · isolamento entre contas (IDOR)', () => {
  /** @type {Record<string, string>} */ const u = {};
  before(async () => {
    u.a = await createUser(db, 'iso.a', { status: 'active' });
    u.b = await createUser(db, 'iso.b', { status: 'active' });
    u.admin = await createUser(db, 'iso.admin', { role: 'admin', status: 'active' });
  });

  it('B usa o id da sublista/item de A ao criar na PRÓPRIA lista: forbidden e nada de A muda', async () => {
    const a = await seed(u.a);
    const b = await seed(u.b);
    err(await apply(u.b, [{ op: 'section.create', id: a.section, listId: b.list, name: 'roubo' }]), 'forbidden');
    err(await apply(u.b, [{ op: 'item.create', id: a.item, listId: b.list, name: 'roubo', quantity: 1, unit: 'un' }]), 'forbidden');
    assert.equal((await row('list_sections', a.section)).name, 'Hortifruti');
    assert.equal((await row('list_items', a.item)).name, 'Tomate');
    assert.equal((await row('list_items', a.item)).owner_id, u.a);
  });

  it('item próprio não entra em sublista de outra pessoa (create e update): not_found', async () => {
    const a = await seed(u.a);
    const b = await seed(u.b);
    err(await apply(u.b, [{ op: 'item.create', id: randomUUID(), listId: b.list, sectionId: a.section, name: 'x', quantity: 1, unit: 'un' }]), 'not_found');
    err(await apply(u.b, [{ op: 'item.update', id: b.loose, sectionId: a.section }]), 'not_found');
    assert.equal((await row('list_items', b.loose)).section_id, null);
  });

  it('ops de lixeira/finalizar com ids de A, vindas de B ou do admin, não tocam em nada de A', async () => {
    const a = await seed(u.a);
    await ok(u.a, [{ op: 'item.delete', id: a.loose }, { op: 'section.delete', id: a.section }]);
    for (const who of [u.b, u.admin]) {
      // apagar o que não é seu é "nada" (idempotente), e restaurar/esvaziar não alcança A.
      await ok(who, [{ op: 'list.delete', id: a.list }, { op: 'item.delete', id: a.item }, { op: 'trash.empty' }]);
      err(await apply(who, [{ op: 'item.restore', id: a.loose }]), 'not_found');
      err(await apply(who, [{ op: 'section.restore', id: a.section }]), 'not_found');
    }
    assert.equal((await row('shopping_lists', a.list)).deleted_at, null);
    assert.ok((await row('list_items', a.loose)).deleted_at, 'item de A continua na lixeira dele');
    assert.ok(await row('list_sections', a.section), 'trash.empty de outro não apagou a sublista de A');
  });

  it('o admin ativo, sem filtro nenhum, não enxerga uma linha sequer de listas dos outros', async () => {
    await seed(u.a);
    for (const t of TABLES) {
      const r = await asUser(db, u.admin, (d) => rows(d, `select owner_id from public.${t}`));
      assert.deepEqual(r, [], t);
    }
  });

  it('desativar, pôr senha provisória ou excluir a conta barra o MESMO token na hora (leitura e RPC)', async () => {
    const c = await createUser(db, 'iso.c', { status: 'active' });
    const ids = await seed(c);
    const readAll = () => asUser(db, c, (d) => rows(d, 'select id from public.shopping_lists'));
    assert.equal((await readAll()).length, 1);

    await db.query(`update public.profiles set status = 'disabled', disabled_reason = 'admin' where id = $1`, [c]);
    assert.deepEqual(await readAll(), []);
    err(await apply(c, [{ op: 'list.update', id: ids.list, name: 'x' }]), 'forbidden');

    await db.query(`update public.profiles set status = 'active', disabled_reason = null, must_change_password = true where id = $1`, [c]);
    assert.deepEqual(await readAll(), []);
    err(await apply(c, [{ op: 'list.update', id: ids.list, name: 'x' }]), 'forbidden');

    await db.query(`update public.profiles set status = 'pending', must_change_password = false where id = $1`, [c]);
    assert.deepEqual(await readAll(), []);
    err(await apply(c, [{ op: 'list.create', id: randomUUID(), name: 'x' }]), 'forbidden');

    // Conta apagada, JWT ainda dentro da validade (sub sem profile).
    await db.query('delete from auth.users where id = $1', [c]);
    err(await apply(c, [{ op: 'list.create', id: randomUUID(), name: 'fantasma' }]), 'forbidden');
    assert.deepEqual(await rows(db, 'select id from public.shopping_lists where owner_id = $1', [c]), []);
  });

  it('JWT "authenticated" sem sub: RPC forbidden e 0 linhas', async () => {
    const r = await as(db, { role: 'authenticated' }, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify([{ op: 'trash.empty' }])]));
    err(r[0].r, 'forbidden');
    for (const t of TABLES) {
      assert.deepEqual(await as(db, { role: 'authenticated' }, (d) => rows(d, `select id from public.${t}`)), [], t);
    }
  });
});

// ---------------------------------------------------------------------------
describe('LST-2 · bypass da RPC (escrita direta e marcador)', () => {
  /** @type {string} */ let a;
  before(async () => {
    a = await createUser(db, 'byp.a', { status: 'active' });
  });

  it('upsert do PostgREST (INSERT … ON CONFLICT DO UPDATE) também é barrado pelo list_guard', async () => {
    const ids = await seed(a);
    const attempts = [
      [`insert into public.shopping_lists (id, owner_id, name) values ($1, $2, 'upsert')
         on conflict (id) do update set name = excluded.name`, [ids.list, a]],
      [`insert into public.list_items (id, owner_id, list_id, name, quantity, unit, price_cents) values ($1, $2, $3, 'x', 1, 'un', 1)
         on conflict (id) do update set price_cents = 0`, [ids.loose, a, ids.list]],
      [`insert into public.purchases (id, owner_id, list_name, total_cents, items) values (gen_random_uuid(), $1, 'forjada', 1, '[]')
         on conflict do nothing`, [a]],
    ];
    for (const [sql, params] of attempts) {
      await assert.rejects(asUser(db, a, (d) => d.query(/** @type {string} */ (sql), /** @type {any[]} */ (params))), /escrita direta não permitida/);
    }
    assert.equal((await row('shopping_lists', ids.list)).name, 'Mercado');
    assert.equal((await row('list_items', ids.loose)).price_cents, 2590);
  });

  it('ninguém de fora tem TRUNCATE/TRIGGER/REFERENCES nas tabelas (TRUNCATE não dispara o trigger por linha)', async () => {
    for (const t of TABLES) {
      for (const role of ['anon', 'authenticated', 'service_role']) {
        for (const priv of ['TRUNCATE', 'TRIGGER', 'REFERENCES']) {
          const [r] = await rows(db, 'select has_table_privilege($1, $2, $3) as x', [role, `public.${t}`, priv]);
          assert.equal(r.x, false, `${role} ${priv} ${t}`);
        }
      }
    }
    await assert.rejects(asUser(db, a, (d) => d.query('truncate public.list_items')), /permission denied/);
  });

  it('se a RPC FALHA no meio do lote, o marcador também não fica ligado na transação', async () => {
    const ids = await seed(a);
    await asUser(db, a, async (d) => {
      await d.exec('begin');
      try {
        const [r] = (await d.query(`select public.apply_list_ops($1::jsonb) as r`, [JSON.stringify([
          { op: 'list.update', id: ids.list, name: 'antes do erro' },
          { op: 'item.create', id: randomUUID(), listId: ids.list, name: 'x', quantity: 0.5, unit: 'un' },
        ])])).rows;
        err(/** @type {any} */ (r).r, 'invalid_input');
        await assert.rejects(d.query(`update public.shopping_lists set name = 'direto' where id = $1`, [ids.list]), /escrita direta não permitida/);
      } finally {
        await d.exec('rollback');
      }
    });
    assert.equal((await row('shopping_lists', ids.list)).name, 'Mercado');
  });

  it('o marcador só existe na RPC: nenhuma função exposta ao PostgREST chama set_config nem toca as listas como definer', async () => {
    // Em SQL cru, set_config('equilibrio.list_ops','on',true) LIBERA a escrita (verificado na revisão):
    // a defesa depende de nenhum caminho do PostgREST conseguir rodar set_config. Este inventário trava isso.
    const exposed = await rows(
      db,
      `select p.proname, p.prosecdef, p.prosrc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
        order by 1`,
    );
    // Parte 3 (0015): price_summary e item_suggestions entraram depois de revisadas pelo Dev Banco
    // (só leitura, SECURITY INVOKER, sem set_config); o QA da Parte 3 confere de novo.
    // Parte 4 (0017, Dev Banco; a revisar pelo QA da Parte 4): share_status, só leitura e invoker.
    // 0019 (Dev Banco; a revisar pelo QA): item_categories, só leitura e invoker. A escrita da
    // memória é do trigger list_items_learn_category (definer, EXECUTE para ninguém).
    assert.deepEqual(exposed.map((f) => f.proname), ['apply_list_ops', 'is_active_user', 'is_admin', 'item_categories', 'item_suggestions', 'price_summary', 'share_status'],
      'função nova exposta no public: revise se ela abre o marcador ou escreve nas listas');
    const readOnly = ['item_categories', 'item_suggestions', 'price_summary', 'share_status'];
    for (const f of exposed) {
      if (f.proname === 'apply_list_ops') continue;
      assert.doesNotMatch(f.prosrc, /set_config|equilibrio\.list_ops|execute\s/i, f.proname);
      if (readOnly.includes(f.proname)) {
        // Leituras da Parte 3: invoker (RLS de quem chama) e nenhuma escrita.
        assert.equal(f.prosecdef, false, `${f.proname} precisa ser SECURITY INVOKER`);
        assert.doesNotMatch(f.prosrc, /\b(insert|update|delete|truncate)\b/i, f.proname);
        continue;
      }
      assert.doesNotMatch(f.prosrc, /\b(shopping_lists|list_sections|list_items|purchases|markets|price_points)\b/, f.proname);
    }
    // Nenhum valor padrão do marcador por papel/banco (ALTER ROLE … SET equilibrio.list_ops).
    assert.deepEqual(await rows(db, `select 1 from pg_db_role_setting where array_to_string(setconfig, ',') like '%equilibrio.list_ops%'`), []);
    // O PostgREST só expõe o schema public (app_private fica fora).
    assert.match(readFileSync(join(root, 'supabase', 'config.toml'), 'utf8'), /^schemas = \["public"\]$/m);
  });

  it('funções das listas: nenhuma SECURITY DEFINER (exceto a ponte estreita do limite de lotes), todas com search_path vazio', async () => {
    const f = await rows(
      db,
      `select n.nspname || '.' || p.proname as name, p.prosecdef, p.proconfig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname = 'public' and p.proname in ('apply_list_ops', 'export_lists', 'job_purge_list_trash', 'list_guard', 'list_guard_links'))
           or n.nspname = 'app_private'`,
    );
    assert.ok(f.length >= 15);
    // Parte 4 (0017, Dev Banco; a revisar pelo QA da Parte 4): o lado do comprador é
    // definer, mas NENHUMA delas é executável por anon/authenticated (só service_role, pela
    // Edge Function share); share_create_rate_hit é uma ponte igual à list_ops_rate_hit.
    // 0018 (QA-38, Dev Banco): share_cancel_owner_links, chamada só pelos triggers de conta (EXECUTE para ninguém).
    const p4 = ['apply_shared_ops', 'share_cancel_owner_links', 'share_create_rate_hit', 'share_leave', 'share_open', 'share_read', 'share_session_lookup'].map((n) => `app_private.${n}`);
    for (const r of f) {
      // QA-18 (0013): app_private.list_ops_rate_hit é a única definer: sem parâmetros,
      // só conta a própria conta no rate_limit_hit, não toca listas nem o marcador.
      assert.equal(r.prosecdef, r.name === 'app_private.list_ops_rate_hit' || p4.includes(r.name), r.name);
      assert.deepEqual(r.proconfig, ['search_path=""'], r.name);
    }
    const p4grants = await rows(
      db,
      `select p.proname, p.pronargs, has_function_privilege('anon', p.oid, 'execute') anon,
              has_function_privilege('authenticated', p.oid, 'execute') authd
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.prosecdef and p.proname <> 'list_ops_rate_hit' order by 1`,
    );
    for (const g of p4grants) {
      assert.equal(g.anon, false, g.proname);
      // Só a ponte do limite de links (sem parâmetros) é do authenticated.
      assert.equal(g.authd, g.proname === 'share_create_rate_hit' && g.pronargs === 0, g.proname);
    }
    const [bridge] = await rows(
      db,
      `select p.prosrc, p.pronargs from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'app_private' and p.proname = 'list_ops_rate_hit'`,
    );
    assert.equal(bridge.pronargs, 0);
    assert.match(bridge.prosrc, /public\.rate_limit_hit\('list_ops', v_uid::text, 60, 60\)/);
    assert.doesNotMatch(bridge.prosrc, /set_config|equilibrio\.list_ops|execute\s|\b(shopping_lists|list_sections|list_items|purchases)\b/);
  });

  it('o lote pega o lock por usuário ANTES da primeira op (tetos não estouram com dois aparelhos)', async () => {
    const [{ src }] = await rows(db, `select prosrc as src from pg_proc where proname = 'apply_list_ops'`);
    const lock = src.indexOf('pg_advisory_xact_lock');
    assert.ok(lock > 0 && lock < src.indexOf('for i in 0'), 'advisory lock antes do laço das ops');
    assert.match(src, /hashtextextended\('equilibrio\.lists:' \|\| v_uid::text/);
  });

  it('[QA-21] função NOVA criada no public ou no app_private não nasce executável por anon/authenticated', async () => {
    await db.exec(`create function public.qa21_probe() returns int language sql as 'select 1';
                   create function app_private.qa21_probe() returns int language sql as 'select 1';`);
    try {
      const [r] = await rows(db, `select has_function_privilege('anon', 'public.qa21_probe()', 'execute') as anon_pub,
                                         has_function_privilege('authenticated', 'public.qa21_probe()', 'execute') as auth_pub,
                                         has_function_privilege('authenticated', 'app_private.qa21_probe()', 'execute') as auth_priv`);
      assert.deepEqual(r, { anon_pub: false, auth_pub: false, auth_priv: false });
    } finally {
      await db.exec('drop function public.qa21_probe(); drop function app_private.qa21_probe();');
    }
  });
});

// ---------------------------------------------------------------------------
describe('LST-3 · tetos e custo de um lote', () => {
  it('[QA-19] a lixeira não serve para passar do teto: no máximo 100 listas somando vivas e apagadas', async () => {
    const z = await createUser(db, 'teto.lixeira', { status: 'active' });
    for (let round = 0; round < 2; round++) {
      const ids = Array.from({ length: 50 }, () => randomUUID());
      await ok(z, ids.map((id) => ({ op: 'list.create', id, name: 'L' })));
      await ok(z, ids.map((id) => ({ op: 'list.delete', id })));
    }
    // 100 listas na lixeira e 0 vivas: a 101ª precisa ser recusada.
    const r = await apply(z, [{ op: 'list.create', id: randomUUID(), name: 'mais uma' }]);
    const [{ n }] = await rows(db, 'select count(*)::int as n from public.shopping_lists where owner_id = $1', [z]);
    assert.equal(r.ok, false, `aceitou a lista nº ${n} (vivas + lixeira)`);
    err(r, 'limit_reached');
    assert.match(r.error.message, /100 listas, contando a lixeira/);
    // Esvaziar a lixeira libera de novo.
    await ok(z, [{ op: 'trash.empty' }, { op: 'list.create', id: randomUUID(), name: 'agora cabe' }]);
  });

  it('[QA-18] um lote não pode multiplicar o trabalho: 20 ops apagar/restaurar sublista de 300 itens (6.000 UPDATEs) são recusadas', async (t) => {
    const z = await createUser(db, 'custo.lote', { status: 'active' });
    const L = randomUUID();
    const S = randomUUID();
    await ok(z, [{ op: 'list.create', id: L, name: 'Grande' }, { op: 'section.create', id: S, listId: L, name: 'S' }]);
    const items = Array.from({ length: 300 }, (_, i) => ({ op: 'item.create', id: randomUUID(), listId: L, sectionId: S, name: `i${i}`, quantity: 1, unit: 'un' }));
    await ok(z, items.slice(0, 200));
    await ok(z, items.slice(200));
    const toggle = [];
    for (let i = 0; i < 10; i++) toggle.push({ op: 'section.delete', id: S }, { op: 'section.restore', id: S });
    const t0 = Date.now();
    const r = await apply(z, toggle);
    const ms = Date.now() - t0;
    assert.equal(r.ok, false, `aceito: 20 ops = ~6.000 linhas alteradas em ${ms} ms (PGlite)`);
    // Código próprio (0014), diferente de limit_reached dos tetos: o front reenvia a op em outro lote.
    err(r, 'batch_too_large');
    // Orçamento de 3000 linhas: cada apagar/restaurar mexe em 301 linhas; estoura na 10ª op (índice 9).
    assert.equal(r.error.opIndex, 9, JSON.stringify(r));
    assert.equal(r.error.message, 'Alterações demais de uma vez. Tente de novo em partes.');
    assert.equal((await row('list_sections', S)).deleted_at, null, 'lote desfeito');
    t.diagnostic(`recusado na op ${r.error.opIndex} em ${ms} ms (PGlite)`);
  });
});

// ---------------------------------------------------------------------------
describe('LST-4 · integridade', () => {
  /** @type {string} */ let a;
  before(async () => {
    a = await createUser(db, 'int.a', { status: 'active' });
  });

  it('arredondamento: app_private.line_cents (banco) = lineCents de app/src/lib/lists/money.ts (front), casos-limite + 5.000 sorteados', async (t) => {
    const tsPath = join(root, 'app', 'node_modules', 'typescript', 'lib', 'typescript.js');
    if (!existsSync(tsPath)) {
      t.skip('app/node_modules ausente (rode npm --prefix app ci)');
      return;
    }
    const ts = createRequire(import.meta.url)(tsPath);
    const src = readFileSync(join(root, 'app', 'src', 'lib', 'lists', 'money.ts'), 'utf8')
      .replace(/^import .*api-types';$/m, "const UNITS = ['un', 'kg', 'g', 'L', 'ml', 'pacote', 'caixa', 'duzia', 'bandeja'];");
    assert.doesNotMatch(src, /^import /m, 'money.ts ganhou import novo: ajuste o teste');
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
    const dir = mkdtempSync(join(tmpdir(), 'qa-money-'));
    let money;
    try {
      writeFileSync(join(dir, 'money.mjs'), js);
      money = await import(pathToFileURL(join(dir, 'money.mjs')).href);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    /** @type {[string, number][]} quantidade (texto exato, como o banco guarda) × preço */
    const cases = [
      ['0.333', 1299], ['1.5', 199], ['0.005', 100], ['0.004', 100], ['1.25', 2], ['0.001', 1], ['0.001', 499], ['0.001', 500],
      ['0.001', 99999999], ['9999', 99999999], ['9998.999', 99999999], ['0.5', 1], ['2.5', 1], ['0.105', 10], ['1.005', 1000],
      ['0.1', 3], ['0.7', 5], ['1.115', 100], ['4.35', 100], ['8.675', 100], ['0.015', 100], ['1', 0], ['3', 33333333],
    ];
    let seed = 20261219;
    const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
    for (let i = 0; i < 5000; i++) {
      const milli = 1 + Math.floor(rnd() * 9_999_000);
      const q = (milli / 1000).toFixed(3).replace(/\.?0+$/, '');
      const p = rnd() < 0.1 ? Math.floor(rnd() * 1000) : Math.floor(rnd() * 100_000_000);
      cases.push([q, p]);
    }
    const db2 = await rows(
      db,
      'select app_private.line_cents(q, p)::text as v from unnest($1::numeric[], $2::int[]) with ordinality as x(q, p, n) order by n',
      [cases.map((c) => c[0]), cases.map((c) => c[1])],
    );
    const diffs = [];
    cases.forEach(([q, p], i) => {
      const front = money.lineCents(Number(q), p); // o front recebe quantity como número ou texto e usa Number()
      if (String(front) !== db2[i].v) diffs.push(`${q} × ${p}: front ${front}, banco ${db2[i].v}`);
    });
    assert.deepEqual(diffs.slice(0, 10), []);
    // E os totais do carrinho/estimativa somam as mesmas linhas.
    const items = cases.slice(0, 300).map(([q, p], i) => ({ quantity: Number(q), priceCents: p, checked: i % 2 === 0 }));
    const sum = items.reduce((s, x, i) => (x.checked ? s + Number(db2[i].v) : s), 0);
    assert.equal(money.cartTotal(items), sum);
  });

  it('retrato da compra não muda depois: renomear lista/sublista/item, mudar preço ou apagar não alteram o histórico', async () => {
    const ids = await seed(a);
    const p = randomUUID();
    await ok(a, [
      { op: 'item.update', id: ids.item, checked: true },
      { op: 'item.update', id: ids.loose, checked: true },
      { op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true },
    ]);
    const before = await row('purchases', p);
    await ok(a, [
      { op: 'list.update', id: ids.list, name: 'Outro nome', limitCents: 1 },
      { op: 'section.update', id: ids.section, name: 'Outra sublista' },
      { op: 'item.update', id: ids.item, name: 'Outro item', priceCents: 1, quantity: 9, checked: true },
      { op: 'item.delete', id: ids.loose },
      { op: 'section.delete', id: ids.section },
      { op: 'trash.empty' },
    ]);
    const after = await row('purchases', p);
    assert.deepEqual(after, before);
    assert.deepEqual(before.items.map((/** @type {any} */ i) => [i.name, i.section, i.line_cents]), [['Arroz', null, 5180], ['Tomate', 'Hortifruti', 1349]]);
    assert.equal(Number(before.total_cents), 6529);
    // Reenviar o MESMO finalize não grava outra compra nem mexe na lista.
    await ok(a, [{ op: 'list.finalize', id: ids.list, purchaseId: p, reuse: false }]);
    assert.ok(await row('shopping_lists', ids.list));
    assert.equal((await rows(db, 'select count(*)::int n from public.purchases where id = $1', [p]))[0].n, 1);
  });

  it('lixeira: depois de qualquer sequência, nenhum item VIVO aponta para sublista na lixeira; a rotina de 30 dias não deixa órfãos', async () => {
    const ids = await seed(a);
    const extra = randomUUID();
    await ok(a, [
      { op: 'item.create', id: extra, listId: ids.list, sectionId: ids.section, name: 'Alface', quantity: 1, unit: 'un' },
      { op: 'item.delete', id: extra }, // apagado ANTES da sublista
      { op: 'section.delete', id: ids.section }, // leva o Tomate junto (mesmo deleted_at)
      { op: 'item.restore', id: extra }, // sublista na lixeira => volta sem sublista
      { op: 'item.update', id: extra, checked: true },
    ]);
    const invariant = async () =>
      rows(
        db,
        `select i.id from public.list_items i join public.list_sections s on s.id = i.section_id
          where i.owner_id = $1 and i.deleted_at is null and s.deleted_at is not null`,
        [a],
      );
    assert.deepEqual(await invariant(), []);
    assert.equal((await row('list_items', extra)).section_id, null);
    // Rotina de 30 dias: a sublista "vence" e sai; o item que estava nela (lixeira) sai junto; nada sobra pendurado.
    await db.query(`update public.list_sections set deleted_at = now() - interval '31 days' where id = $1`, [ids.section]);
    await db.query(`update public.list_items set deleted_at = now() - interval '31 days' where id = $1`, [ids.item]);
    await rows(db, 'select public.job_purge_list_trash()');
    assert.equal(await row('list_sections', ids.section), undefined);
    assert.equal(await row('list_items', ids.item), undefined);
    assert.ok(await row('list_items', extra));
    assert.deepEqual(
      await rows(db, `select i.id from public.list_items i where i.section_id is not null and not exists (select 1 from public.list_sections s where s.id = i.section_id)`),
      [],
    );
    // E a compra finaliza só com os vivos marcados.
    const p = randomUUID();
    await ok(a, [{ op: 'list.finalize', id: ids.list, purchaseId: p, reuse: true }]);
    assert.deepEqual((await row('purchases', p)).items.map((/** @type {any} */ i) => i.name), ['Alface']);
  });
});

// ---------------------------------------------------------------------------
// Re-verificação v0.6.1 (0013/0014): a ponte SECURITY DEFINER do limite de lotes não pode
// ser usada contra outra conta nem trancar a própria por mais de 1 minuto.
/** Igual a apply, mas SEM zerar o contador de lotes (para testar o limite). @param {string} who @param {unknown} ops */
async function rawApply(who, ops) {
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  return r.r;
}
/** @param {string} who @param {unknown[]} ops */
async function rawOk(who, ops) {
  const r = await rawApply(who, ops);
  assert.deepEqual(r, { ok: true, applied: ops.length }, JSON.stringify(r));
}

describe('LST-5 · re-verificação: limite de lotes (app_private.list_ops_rate_hit)', () => {
  it('a ponte só conta a PRÓPRIA conta: chamá-la direto não afeta outra pessoa; anon nem alcança', async () => {
    const x = await createUser(db, 'rv.rate.x', { status: 'active' });
    const y = await createUser(db, 'rv.rate.y', { status: 'active' });
    await assert.rejects(as(db, { role: 'anon' }, (d) => d.query('select app_private.list_ops_rate_hit()')), /permission denied/);
    // Com SQL cru (o PostgREST não expõe app_private), x gasta o próprio limite…
    for (let i = 0; i < 61; i++) await asUser(db, x, (d) => d.query('select app_private.list_ops_rate_hit()'));
    err(await rawApply(x, [{ op: 'trash.empty' }]), 'rate_limited');
    // …e y segue normal: a chave é o auth.uid() de quem chama, não um parâmetro.
    await rawOk(y, [{ op: 'list.create', id: randomUUID(), name: 'livre' }]);
    const keys = await rows(db, `select key, hits from public.rate_limits where bucket = 'list_ops' and key = any($1)`, [[x, y]]);
    assert.deepEqual(keys.map((k) => k.key).sort(), [x, y].sort());
    assert.equal(keys.find((k) => k.key === y).hits, 1);
    const [{ n }] = await rows(db, `select pronargs as n from pg_proc where proname = 'list_ops_rate_hit'`);
    assert.equal(n, 0, 'sem parâmetros: não dá para escolher outra chave');
  });

  it('recusas não estendem a espera: passado 1 minuto do início da janela, o envio volta (fila offline não fica presa)', async () => {
    const z = await createUser(db, 'rv.rate.z', { status: 'active' });
    for (let i = 0; i < 60; i++) await rawOk(z, [{ op: 'trash.empty' }]);
    for (let i = 0; i < 10; i++) err(await rawApply(z, [{ op: 'trash.empty' }]), 'rate_limited'); // a fila tentando de novo
    await db.query(`update public.rate_limits set window_start = window_start - interval '61 seconds' where bucket = 'list_ops' and key = $1`, [z]);
    await rawOk(z, [{ op: 'list.create', id: randomUUID(), name: 'voltou' }]);
  });

  it('[QA-26, lado do banco] \\u0000 num nome é recusado pelo jsonb ANTES da RPC (22P05): não há envelope {ok:false}', async () => {
    const body = JSON.stringify([{ op: 'list.create', id: randomUUID(), name: 'Colado\u0000do app' }]);
    await assert.rejects(db.query('select $1::jsonb', [body]), (e) => /** @type {any} */ (e).code === '22P05');
  });
});
