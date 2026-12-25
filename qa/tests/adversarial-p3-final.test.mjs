// @ts-check
// Re-verificação final da Parte 3 (docs/reviews/p3.md, seção "Re-verificação final (v0.7.5)").
// Foco: a migration 0016 aplicada sobre DADOS EXISTENTES da 0015 (preços que tinham market_id),
// a exportação e a chave do produto com os caracteres novos da 0016 (QA-31).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { asService, asUser, createUser, migrationFiles, resetListOpsRate, rows } from '../../supabase/tests/support/db.mjs';
import { itemKey } from '../../supabase/tests/support/item-key.mjs';

const support = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'tests', 'support');
const migrations = join(support, '..', '..', 'migrations');
const esc = (/** @type {string} */ s) => s.replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

// O PGlite está no pacote supabase (o qa/ não o instala).
const { PGlite } = createRequire(join(support, 'db.mjs'))('@electric-sql/pglite');

// Banco só até a 0015 (como estava em produção antes da v0.7.4).
const db = new PGlite();
await db.exec(readFileSync(join(support, 'supabase-stub.sql'), 'utf8'));
const files = migrationFiles();
for (const f of files.filter((x) => x < '0016')) await db.exec(readFileSync(join(migrations, f), 'utf8'));

/** @param {string} who @param {unknown[]} ops */
async function ok(who, ops) {
  await resetListOpsRate(db);
  const [r] = await asUser(db, who, (d) => rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
  assert.deepEqual(r.r, { ok: true, applied: ops.length }, JSON.stringify(r.r));
}
/** @param {string} who @param {string[]} keys */
async function summary(who, keys) {
  return (await asUser(db, who, (d) => rows(d, 'select public.price_summary($1::text[]) as r', [keys])))[0].r;
}
/**
 * Exportação SEM os campos novos da Parte 4 (0017: shareLinks e items[].shopper*), que
 * não existem antes da 0016 aplicada "com as seguintes"; o resto precisa ficar igual.
 * @param {string} who
 */
async function exportOf(who) {
  const e = (await asService(db, (d) => rows(d, 'select public.export_lists($1) as r', [who])))[0].r;
  delete e.shareLinks;
  delete e.itemCategories; // 0019 (Dev Banco): campo novo, fora da comparação da 0016
  for (const l of e.lists) for (const i of l.items) { delete i.shopperMarked; delete i.shopperNickname; }
  return e;
}
/** @param {string} who @param {string} name */
async function market(who, name) {
  const id = randomUUID();
  await ok(who, [{ op: 'market.create', id, name }]);
  return id;
}
/**
 * Lista com itens marcados com preço, finalizada.
 * @param {string} who @param {string|null} marketId @param {Array<[string, number, string, number]>} items [nome, qtd, unidade, preço]
 */
async function buy(who, marketId, items) {
  const list = randomUUID();
  const purchase = randomUUID();
  /** @type {any[]} */
  const ops = [{ op: 'list.create', id: list, name: 'Compra' }];
  for (const [name, quantity, unit, price] of items) {
    const id = randomUUID();
    ops.push({ op: 'item.create', id, listId: list, name, quantity, unit, priceCents: price }, { op: 'item.update', id, checked: true });
  }
  ops.push({ op: 'list.finalize', id: list, purchaseId: purchase, reuse: false, marketId });
  await ok(who, ops);
  return purchase;
}

// ----- Dados na 0015 -----
const U1 = await createUser(db, 'final.um', { status: 'active' });
const U2 = await createUser(db, 'final.dois', { status: 'active' });
const U3 = await createUser(db, 'final.tres', { status: 'active' });
const MA = await market(U1, 'Atacado');
const MB = await market(U1, 'Bairro');
const MC = await market(U1, 'Centro');
await buy(U1, MA, [['Arroz', 1, 'un', 2300], ['Feijão', 1, 'pacote', 800], ['Queijo', 200, 'g', 5], ['Leite', 1, 'L', 590]]);
await buy(U1, MB, [['Arroz', 1, 'un', 2400], ['Feijão', 2, 'pacote', 790], ['Queijo', 0.5, 'kg', 4590]]);
await buy(U1, MC, [['Arroz', 1, 'un', 2500], ['Leite', 500, 'ml', 1]]);
await buy(U1, null, [['Feijão', 1, 'pacote', 850]]);
const L = randomUUID();
await ok(U1, [
  { op: 'list.create', id: L, name: 'Próxima', marketId: MA },
  { op: 'market.update', id: MB, name: 'Bairro Novo' }, // renomeado: o resumo mostra o nome atual
  { op: 'market.delete', id: MC }, // apagado na 0015: a FK zerou o market_id da compra E dos preços
]);
const MX = await market(U2, 'Do Dois');
await buy(U2, MX, [['Arroz', 1, 'un', 9999]]);
const M3 = await market(U3, 'Três');
await buy(U3, M3, [['Arroz', 1, 'un', 2300]]);
await buy(U3, M3, [['Arroz\u200e', 1, 'un', 2600]]); // chave antiga "arroz\u200e" (QA-31)

const KEYS = ['arroz', 'feijao', 'queijo', 'leite'];
const before = {
  invariant: await rows(db, `select count(*)::int n, count(*) filter (where pp.market_id is not distinct from pu.market_id)::int same
                               from public.price_points pp join public.purchases pu on pu.id = pp.purchase_id`),
  s1: await summary(U1, KEYS),
  s2: await summary(U2, KEYS),
  s3: await summary(U3, ['arroz']),
  e1: await exportOf(U1),
  e2: await exportOf(U2),
  counts: await rows(db, `select (select count(*) from public.price_points)::int pp, (select count(*) from public.purchases)::int pu`),
};

// ----- Aplica a 0016 (e as seguintes) -----
for (const f of files.filter((x) => x >= '0016')) await db.exec(readFileSync(join(migrations, f), 'utf8'));

describe('FIN-1 · 0016 sobre dados existentes da 0015', () => {
  it('na 0015 o market_id do preço sempre era o da compra (finalize grava os dois; a FK zera os dois): tirar a coluna não perde nada', () => {
    assert.deepEqual(before.invariant, [{ n: before.counts[0].pp, same: before.counts[0].pp }]);
    assert.ok(before.counts[0].pp >= 13);
  });

  it('price_summary de cada conta é IGUAL antes e depois (mercado vivo, renomeado, apagado, sem mercado; g/kg e ml/L)', async () => {
    assert.deepEqual(await summary(U1, KEYS), before.s1);
    assert.deepEqual(await summary(U2, KEYS), before.s2);
    // Conferência do conteúdo (para o "igual" não ser igual por estar vazio).
    const arroz = before.s1.find((/** @type {any} */ r) => r.name_key === 'arroz');
    assert.equal(arroz.last.unit_price_cents, 2500);
    assert.equal(arroz.last.market_id, null); // Centro foi apagado
    assert.equal(arroz.last.market_name, 'Centro'); // retrato
    assert.deepEqual(arroz.markets.map((/** @type {any} */ m) => [m.market_name, m.unit_price_cents]).sort(), [['Atacado', 2300], ['Bairro Novo', 2400]]);
  });

  it('a exportação de cada conta é IGUAL antes e depois (pricePoints[].marketId agora vem da compra)', async () => {
    assert.deepEqual(await exportOf(U1), before.e1);
    assert.deepEqual(await exportOf(U2), before.e2);
    const ids = new Set(before.e1.pricePoints.map((/** @type {any} */ p) => p.marketId));
    assert.deepEqual([...ids].sort(), [MA, MB, null].sort());
  });

  it('nenhum preço ou compra some (só os que ficam sem chave, e aqui não há nenhum); a coluna e a guarda ficam certas', async () => {
    const [c] = await rows(db, `select (select count(*) from public.price_points)::int pp, (select count(*) from public.purchases)::int pu`);
    assert.deepEqual(c, before.counts[0]);
    const col = await rows(db, `select 1 from information_schema.columns where table_schema = 'public' and table_name = 'price_points' and column_name = 'market_id'`);
    assert.equal(col.length, 0);
    await assert.rejects(db.query(`update public.price_points set unit_price_cents = 1`), /imutáve/);
  });

  it('QA-31 sobre dados antigos: "Arroz\\u200e" passa a ser o mesmo produto que "Arroz" (o último preço é o mais novo dos dois)', async () => {
    assert.equal(before.s3[0].last.unit_price_cents, 2300); // antes: produtos diferentes
    const after = await summary(U3, ['arroz']);
    assert.equal(after.length, 1);
    assert.equal(after[0].last.unit_price_cents, 2600);
    assert.deepEqual(after[0].markets.map((/** @type {any} */ m) => m.unit_price_cents), [2600]);
  });

  it('depois da 0016: apagar um mercado com preços antigos tira ele da comparação, guarda o retrato e zera a lista; finalizar segue gravando', async () => {
    await ok(U1, [{ op: 'market.delete', id: MA }]);
    const s = await summary(U1, ['arroz', 'queijo']);
    const arroz = s.find((/** @type {any} */ r) => r.name_key === 'arroz');
    assert.deepEqual(arroz.markets.map((/** @type {any} */ m) => m.market_name), ['Bairro Novo']);
    const [l] = await rows(db, 'select market_id from public.shopping_lists where id = $1', [L]);
    assert.equal(l.market_id, null);
    const ex = await exportOf(U1);
    const fromA = ex.pricePoints.filter((/** @type {any} */ p) => p.marketName === 'Atacado');
    assert.ok(fromA.length === 4 && fromA.every((/** @type {any} */ p) => p.marketId === null), JSON.stringify(fromA));
    await buy(U1, MB, [['Arroz', 1, 'un', 2450]]);
    const again = (await summary(U1, ['arroz']))[0];
    assert.deepEqual([again.last.unit_price_cents, again.last.market_id, again.last.market_name], [2450, MB, 'Bairro Novo']);
  });
});

describe('FIN-2 · chave do produto com os caracteres novos da 0016', () => {
  it('fuzz: 4000 textos com os invisíveis e as pontas novas dão a MESMA chave no banco e na referência JS (o front passa nos mesmos vetores)', async () => {
    const alphabet = ['a', 'B', 'é', 'Ç', ' ', '\u00a0', '\u2003', '\u200b', '\u200e', '\u200f', '\u202a', '\u202b', '\u202c', '\u202d', '\u202e',
      '\u2061', '\u2062', '\u2063', '\u2064', '\u2066', '\u2067', '\u2068', '\u2069', '\u180e', '\u2010', '\u2011', '\u2012', '\u2013', '\u2014',
      '„', '‚', '‹', '›', '«', '»', '“', '”', '…', '-', '.', '\u0301', '\u00ad', '\ufeff', '\u2060', '\u2065', '\u2015', '\u2070', 'ß', '😀', '\t', 'x'];
    let seed = 20261221;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const samples = Array.from({ length: 4000 }, () => Array.from({ length: 1 + Math.floor(rnd() * 10) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join(''));
    const got = await rows(db, 'select app_private.item_key(x) k from unnest($1::text[]) with ordinality u(x, i) order by i', [samples]);
    const diffs = samples.filter((s, i) => got[i].k !== itemKey(s)).map((s) => esc(s));
    assert.deepEqual(diffs.slice(0, 5), [], `${diffs.length} divergências`);
  });
});
