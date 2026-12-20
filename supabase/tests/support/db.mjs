// @ts-check
// Helpers dos testes: sobe um PGlite em memória com o stub do Supabase e
// TODAS as migrations de supabase/migrations, em ordem.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, '..', '..', 'migrations');

export const DOMAIN = '@users.equilibrio-merk.invalid';

export function migrationFiles() {
  return readdirSync(migrationsDir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
}

/** @returns {Promise<PGlite>} */
export async function createDb() {
  const db = new PGlite();
  await db.exec(readFileSync(join(here, 'supabase-stub.sql'), 'utf8'));
  for (const file of migrationFiles()) {
    try {
      await db.exec(readFileSync(join(migrationsDir, file), 'utf8'));
    } catch (err) {
      throw new Error(`migration ${file} falhou: ${/** @type {Error} */ (err).message}`);
    }
  }
  return db;
}

/**
 * Cria usuário em auth.users (como o GoTrue faria) — o trigger cria o profile.
 * @param {PGlite} db
 * @param {string} username
 * @param {{ role?: 'user'|'admin', status?: 'pending'|'active'|'disabled', disabledReason?: string|null, lastSeenAt?: string|null, createdAt?: string }} [opts]
 * @returns {Promise<string>} id
 */
export async function createUser(db, username, opts = {}) {
  const res = await db.query('insert into auth.users (email) values ($1) returning id', [username + DOMAIN]);
  const id = /** @type {{id: string}} */ (res.rows[0]).id;
  const status = opts.status ?? 'pending';
  const reason = status === 'disabled' ? (opts.disabledReason ?? 'admin') : null;
  await db.query(
    `update public.profiles
        set role = $2, status = $3, disabled_reason = $4,
            last_seen_at = $5::timestamptz,
            created_at = coalesce($6::timestamptz, created_at)
      where id = $1`,
    [id, opts.role ?? 'user', status, reason, opts.lastSeenAt ?? null, opts.createdAt ?? null],
  );
  return id;
}

/**
 * Executa `fn` como um papel do PostgREST (anon/authenticated/service_role),
 * com as claims do JWT em request.jwt.claims. Sempre volta para o superusuário.
 * @template T
 * @param {PGlite} db
 * @param {{ role: 'anon'|'authenticated'|'service_role', sub?: string }} who
 * @param {(db: PGlite) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function as(db, who, fn) {
  const claims = JSON.stringify(who.sub ? { sub: who.sub, role: who.role } : { role: who.role });
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  await db.exec(`set role ${who.role}`);
  try {
    return await fn(db);
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

/** @param {PGlite} db @param {string} id */
export const asUser = (db, id, /** @type {(db: PGlite) => Promise<any>} */ fn) =>
  as(db, { role: 'authenticated', sub: id }, fn);

/** @param {PGlite} db */
export const asAnon = (db, /** @type {(db: PGlite) => Promise<any>} */ fn) => as(db, { role: 'anon' }, fn);

/** @param {PGlite} db */
export const asService = (db, /** @type {(db: PGlite) => Promise<any>} */ fn) => as(db, { role: 'service_role' }, fn);

/** Retorna as linhas de uma consulta. @param {PGlite} db @param {string} sql @param {any[]} [params] */
export async function rows(db, sql, params) {
  return /** @type {any[]} */ ((await db.query(sql, params)).rows);
}

/**
 * Zera o contador de lotes da apply_list_ops (60/min por conta, migration 0013).
 * Os testes funcionais fazem dezenas de chamadas por segundo com o mesmo usuário;
 * o limite em si é testado em lists-qa-fixes.test.mjs.
 * @param {PGlite} db
 */
export async function resetListOpsRate(db) {
  await db.query(`delete from public.rate_limits where bucket = 'list_ops'`);
}

export const HASH_A = 'a'.repeat(64);
export const HASH_B = 'b'.repeat(64);
