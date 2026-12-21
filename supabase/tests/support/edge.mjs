// @ts-check
// Monta as Edge Functions contra o Supabase falso (PGlite) para os testes.
import './webcrypto.mjs';
import { randomUUID } from 'node:crypto';
import { createDb, rows, as, DOMAIN } from './db.mjs';
import { createFakeSupabase, SERVICE_KEY, SUPABASE_URL, ANON_KEY as LEGACY_ANON_KEY, SECRET_KEY, PUBLISHABLE_KEY, DEFAULT_KEYS } from './fake-supabase.mjs';
import { createServer } from '../../functions/_shared/http.js';
import { register } from '../../functions/_shared/handlers/register.js';
import { login } from '../../functions/_shared/handlers/login.js';
import { admin } from '../../functions/_shared/handlers/admin.js';
import { account } from '../../functions/_shared/handlers/account.js';
import { contact } from '../../functions/_shared/handlers/contact.js';
import { share, SHARE_MAX_BODY_BYTES } from '../../functions/_shared/handlers/share.js';

/** A chave pública que o front manda (Bearer) quando não há sessão, no modo padrão. */
export const ANON_KEY = DEFAULT_KEYS === 'new' ? PUBLISHABLE_KEY : LEGACY_ANON_KEY;
export const ORIGIN = 'https://app.equilibrio.example';
export const SALT = 'sal-de-teste-com-mais-de-32-caracteres-ok';
/** Ambiente das funções com as chaves legadas (o runtime injeta SUPABASE_*). */
export const LEGACY_ENV = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  SUPABASE_ANON_KEY: LEGACY_ANON_KEY,
  IP_HASH_SALT: SALT,
  ALLOWED_ORIGINS: `${ORIGIN}, http://localhost:5173`,
};
/**
 * Com as chaves novas: EQ_SERVICE_KEY/EQ_ANON_KEY definidos; o runtime ainda injeta
 * as SUPABASE_* legadas (desligadas no projeto: o fake as recusa).
 */
export const NEW_KEYS_ENV = { ...LEGACY_ENV, EQ_SERVICE_KEY: SECRET_KEY, EQ_ANON_KEY: PUBLISHABLE_KEY };
export const ENV = DEFAULT_KEYS === 'new' ? NEW_KEYS_ENV : LEGACY_ENV;
export const HANDLERS = { register, login, admin, account, contact, share };
export const STRONG = 'Cavalo-Bateria-Grampo-42';
export const ADMIN_PW = 'Senha-Do-Admin-Bem-Longa-9';

/**
 * @param {{ hook?: boolean, env?: Record<string, string>, keys?: 'legacy'|'new' }} [opts]
 *   env: sobrepõe variáveis (ex.: CAPTCHA_ENABLED); keys: chaves aceitas pelo projeto
 *   falso e o ambiente das funções correspondente (padrão: EQ_TEST_KEYS)
 */
export async function setupEdge(opts = {}) {
  const baseEnv = opts.keys === 'new' ? NEW_KEYS_ENV : opts.keys === 'legacy' ? LEGACY_ENV : ENV;
  const db = await createDb();
  const fake = createFakeSupabase(db, opts);
  /** @type {number[]} */
  const sleeps = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {Record<string, (req: Request) => Promise<Response>>} */
  const servers = {};
  for (const [name, h] of Object.entries(HANDLERS)) {
    servers[name] = createServer(h, {
      env: { ...baseEnv, ...(opts.env ?? {}) },
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      jitterMs: () => 0,
      log: (m) => logs.push(m),
      maxBodyBytes: name === 'share' ? SHARE_MAX_BODY_BYTES : undefined,
    });
  }

  /**
   * @param {keyof typeof HANDLERS} fn
   * @param {unknown} body
   * @param {{ token?: string|null, ip?: string, origin?: string|null, method?: string, contentType?: string, raw?: string, headers?: Record<string, string> }} [o]
   *   ip: o X-Forwarded-For como chega à função (o gateway ACRESCENTA o IP real no fim).
   */
  async function call(fn, body, o = {}) {
    /** @type {Record<string, string>} */
    const headers = { 'content-type': o.contentType ?? 'application/json', 'x-forwarded-for': o.ip ?? '203.0.113.7', ...(o.headers ?? {}) };
    if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
    // Sem sessão, o front manda a chave pública como Bearer (a do modo deste projeto falso).
    const token = o.token === undefined ? (fake.state.keys === 'new' ? PUBLISHABLE_KEY : LEGACY_ANON_KEY) : o.token;
    if (token) headers.authorization = `Bearer ${token}`;
    const method = o.method ?? 'POST';
    const req = new Request(`${SUPABASE_URL}/functions/v1/${fn}`, {
      method,
      headers,
      body: method === 'GET' || method === 'OPTIONS' ? undefined : (o.raw ?? JSON.stringify(body)),
    });
    const res = await servers[fn](req);
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  }

  /**
   * Cria usuário com senha (como se tivesse passado pelo register) e ajusta o profile.
   * @param {string} username
   * @param {{ password?: string, role?: 'user'|'admin', status?: 'pending'|'active'|'disabled', mustChange?: boolean }} [o]
   */
  async function seedUser(username, o = {}) {
    const [u] = await rows(db, 'insert into auth.users (email, encrypted_password) values ($1, $2) returning id', [
      username + DOMAIN,
      `fakehash:${o.password ?? STRONG}`,
    ]);
    const status = o.status ?? 'active';
    await db.query(
      `update public.profiles set role = $2, status = $3, disabled_reason = $4, must_change_password = $5 where id = $1`,
      [u.id, o.role ?? 'user', status, status === 'disabled' ? 'admin' : null, o.mustChange ?? false],
    );
    return /** @type {string} */ (u.id);
  }

  /** Faz login e devolve o access token. @param {string} username @param {string} [password] */
  async function tokenFor(username, password = STRONG) {
    const r = await call('login', { username, password });
    if (!r.json.ok) throw new Error(`login de teste falhou: ${JSON.stringify(r.json)}`);
    return /** @type {string} */ (r.json.data.session.access_token);
  }

  /** @param {string} event */
  const auditCount = async (event) =>
    (await rows(db, 'select count(*)::int as n from public.audit_log where event = $1', [event]))[0].n;

  /**
   * Parte 4: o dono cria uma lista (com um item) e gera o link pela apply_list_ops.
   * @param {string} ownerId
   * @returns {Promise<{ listId: string, itemId: string, code: string }>}
   */
  async function newShare(ownerId) {
    const listId = randomUUID();
    const itemId = randomUUID();
    const apply = async (/** @type {unknown} */ ops) => {
      await db.query(`delete from public.rate_limits where bucket = 'list_ops'`);
      const [r] = await as(db, { role: 'authenticated', sub: ownerId }, (d) =>
        rows(d, 'select public.apply_list_ops($1::jsonb) as r', [JSON.stringify(ops)]));
      if (!r.r.ok) throw new Error(`apply_list_ops de teste falhou: ${JSON.stringify(r.r)}`);
      return r.r;
    };
    await apply([
      { op: 'list.create', id: listId, name: 'Compras da semana', limitCents: 20000 },
      { op: 'item.create', id: itemId, listId, name: 'Arroz', quantity: 1, unit: 'un' },
    ]);
    const r = await apply([{ op: 'share.create', id: randomUUID(), listId }]);
    return { listId, itemId, code: r.shareCode };
  }

  return { db, fake, call, seedUser, tokenFor, sleeps, logs, auditCount, newShare };
}
