// @ts-check
// "Supabase falso" para testar as Edge Functions no Node, sem Docker:
// cada chamada HTTP que o adaptador (_shared/backend.js) faz ao GoTrue
// (/auth/v1) ou ao PostgREST (/rest/v1) vira SQL no PGlite — como service_role
// (igual ao PostgREST) ou como supabase_auth_admin (igual ao GoTrue chamando o
// hook). Assim os testes exercitam as migrations, os grants e o RLS reais.
//
// Simplificações (documentadas em tests/README.md): senha guardada como
// "fakehash:<senha>", JWT sem assinatura real ("fakesig"), filtros PostgREST só
// do tipo col=eq.valor, order e limit.
//
// Chaves: no modo `legacy` (padrão) valem as JWT legadas (apikey + Bearer). No
// modo `new` o fake imita o gateway com as chaves legadas DESLIGADAS: só
// sb_secret_/sb_publishable_ no apikey; chave de API no Bearer => 401; a secret
// key vale service_role, a publishable vale anon. EQ_TEST_KEYS=new roda a suíte
// inteira nesse modo.
import { as } from './db.mjs';

export const SERVICE_KEY = 'service-role-key-de-teste';
/** Chaves novas (não JWT). Valores de teste com ponto: o detector de segredos do lint não os confunde com chaves reais. */
export const SECRET_KEY = 'sb_secret_teste.nao.e.chave.real';
export const PUBLISHABLE_KEY = 'sb_publishable_teste.nao.e.chave.real';
/** Modo padrão das chaves nos testes. @type {'legacy'|'new'} */
export const DEFAULT_KEYS = process.env.EQ_TEST_KEYS === 'new' ? 'new' : 'legacy';
export const SUPABASE_URL = 'https://projeto-teste.supabase.co';

/** @param {Record<string, unknown>} payload */
export function fakeJwt(payload) {
  const b64 = (/** @type {unknown} */ o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.fakesig`;
}

export const ANON_KEY = fakeJwt({ role: 'anon', iss: 'supabase' });

const IDENT = /^[a-z_]+$/;
const TABLES = new Set(['profiles', 'audit_log', 'admin_messages']);
const SET_RETURNING = new Set(['admin_audit_feed', 'admin_messages_feed']);

/**
 * @param {import('@electric-sql/pglite').PGlite} db
 * @param {{ hook?: boolean, keys?: 'legacy'|'new' }} [opts] hook: simula o Custom Access Token hook ligado;
 *   keys: quais chaves de API o projeto aceita (ver o topo do arquivo)
 */
export function createFakeSupabase(db, opts = {}) {
  const keys = opts.keys ?? DEFAULT_KEYS;
  const state = {
    keys,
    hook: opts.hook ?? true,
    /** força 429 no password grant */
    gotrueRateLimited: false,
    /** falha o PATCH de profiles (testa rollback do cadastro) */
    failProfilePatch: false,
    /** @type {string[]} */
    calls: [],
    /** credencial de cada pedido ao Supabase (headers apikey e Authorization) */
    /** @type {{ method: string, path: string, apikey: string|undefined, authorization: string|undefined }[]} */
    requests: [],
    /** simula o CAPTCHA ligado no Supabase Auth (QA-01) */
    captchaRequired: false,
    /** password grants recebidos: cabeçalho X-Forwarded-For, bearer, papel que o gateway deu e corpo */
    /** @type {{ xff: string|undefined, bearer: string, role: string|null, body: any }[]} */
    grants: [],
    /** chamadas ao siteverify do Turnstile (corpo form-urlencoded) */
    /** @type {URLSearchParams[]} */
    turnstile: [],
  };

  /** @param {number} status @param {unknown} body */
  const reply = (status, body) =>
    new Response(body === undefined ? null : JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  /** @param {string} sql @param {any[]} [params] */
  const service = async (sql, params) => as(db, { role: 'service_role' }, async (d) => (await d.query(sql, params)).rows);

  /** @param {URLSearchParams} sp */
  function filters(sp) {
    /** @type {string[]} */
    const where = [];
    /** @type {any[]} */
    const params = [];
    for (const [k, v] of sp) {
      if (['select', 'order', 'limit'].includes(k)) continue;
      if (!IDENT.test(k) || !v.startsWith('eq.')) throw new Error(`filtro não suportado: ${k}=${v}`);
      params.push(v.slice(3));
      where.push(`"${k}" = $${params.length}`);
    }
    return { where: where.length ? `where ${where.join(' and ')}` : '', params };
  }

  /** @param {URLSearchParams} sp */
  function cols(sp) {
    const s = sp.get('select') ?? '*';
    if (s === '*') return '*';
    return s.split(',').map((c) => {
      if (!IDENT.test(c)) throw new Error(`coluna inválida: ${c}`);
      return `"${c}"`;
    }).join(', ');
  }

  /** @param {URLSearchParams} sp */
  function orderLimit(sp) {
    let out = '';
    const order = sp.get('order');
    if (order) {
      const [c, dir] = order.split('.');
      if (!IDENT.test(c) || !['asc', 'desc'].includes(dir)) throw new Error('order inválido');
      out += ` order by "${c}" ${dir}`;
    }
    const limit = sp.get('limit');
    if (limit) out += ` limit ${Number.parseInt(limit, 10)}`;
    return out;
  }

  /** @param {{ sub: string, session_id: string }} c */
  const accessToken = (c) => fakeJwt({ ...c, role: 'authenticated', aud: 'authenticated' });

  /**
   * Papel que o gateway dá ao pedido pelos headers de chave, ou null (401).
   * 'user' = o Bearer é um JWT (de usuário); quem confere é o GoTrue/PostgREST.
   * @param {Record<string, string>} h
   * @returns {'service_role'|'anon'|'user'|null}
   */
  function gatewayRole(h) {
    const auth = h.Authorization;
    const bearer = auth === undefined ? null : auth.replace(/^Bearer /, '');
    if (keys === 'new') {
      if (h.apikey !== SECRET_KEY && h.apikey !== PUBLISHABLE_KEY) return null; // legadas desligadas
      if (bearer === null) return h.apikey === SECRET_KEY ? 'service_role' : 'anon';
      if (/^sb_/.test(bearer) || bearer === SERVICE_KEY || bearer === ANON_KEY) return null; // chave no Bearer
      return 'user';
    }
    if (h.apikey !== SERVICE_KEY && h.apikey !== ANON_KEY) return null;
    if (bearer === SERVICE_KEY) return h.apikey === SERVICE_KEY ? 'service_role' : null;
    if (bearer === ANON_KEY || bearer === null) return 'anon';
    return 'user';
  }

  /** @type {typeof fetch} */
  async function fakeFetch(input, init = {}) {
    const url = new URL(String(input));
    const method = init.method ?? 'GET';
    const h = /** @type {Record<string, string>} */ (init.headers ?? {});
    const p = url.pathname;
    state.calls.push(`${method} ${p}`);
    if (url.origin === SUPABASE_URL) state.requests.push({ method, path: p, apikey: h.apikey, authorization: h.Authorization });
    // Turnstile (CAPTCHA): token "ok-*" é válido; qualquer outro, não.
    if (url.host === 'challenges.cloudflare.com') {
      const form = new URLSearchParams(String(init.body ?? ''));
      state.turnstile.push(form);
      return reply(200, { success: (form.get('response') ?? '').startsWith('ok-') });
    }
    const body = init.body ? JSON.parse(String(init.body)) : undefined;

    try {
      // ------------------------------ GoTrue ------------------------------
      if (p === '/auth/v1/token' && method === 'POST') {
        if (url.searchParams.get('grant_type') !== 'password') return reply(400, { msg: 'unsupported' });
        const bearer = (h.Authorization ?? '').replace(/^Bearer /, '');
        const role = gatewayRole(h);
        state.grants.push({ xff: h['X-Forwarded-For'], bearer, role, body });
        if (role === null || role === 'user') return reply(401, { msg: 'invalid api key' });
        if (state.gotrueRateLimited) return reply(429, { code: 429, error_code: 'over_request_rate_limit', msg: 'Request rate limit reached' });
        // Como o GoTrue real: chamada com credencial de admin dispensa o CAPTCHA.
        if (state.captchaRequired && role !== 'service_role') {
          const t = body?.gotrue_meta_security?.captcha_token;
          if (typeof t !== 'string' || !t.startsWith('ok-')) {
            return reply(400, { code: 400, error_code: 'captcha_failed', msg: 'captcha protection: request disallowed (no captcha_token found)' });
          }
        }
        const [u] = (await db.query('select id, encrypted_password from auth.users where email = $1', [body.email])).rows;
        const user = /** @type {any} */ (u);
        if (!user || user.encrypted_password !== `fakehash:${body.password}`) {
          return reply(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        }
        // Como o GoTrue real: grava na sessão o IP que recebeu no X-Forwarded-For.
        const [s] = (await db.query('insert into auth.sessions (user_id, ip, user_agent) values ($1, $2::inet, $3) returning id', [
          user.id, h['X-Forwarded-For'] ?? null, 'edge-function',
        ])).rows;
        const sessionId = /** @type {any} */ (s).id;
        if (state.hook) {
          const event = { user_id: user.id, claims: { sub: user.id, role: 'authenticated', session_id: sessionId }, authentication_method: 'password' };
          const [r] = await as(db, { role: /** @type {any} */ ('supabase_auth_admin') }, async (d) =>
            (await d.query('select public.custom_access_token_hook($1::jsonb) as out', [JSON.stringify(event)])).rows,
          );
          const out = /** @type {any} */ (r).out;
          if (out.error) {
            await db.query('delete from auth.sessions where id = $1', [sessionId]);
            return reply(out.error.http_code, { code: out.error.http_code, error_code: 'unexpected_failure', msg: out.error.message });
          }
        }
        return reply(200, {
          access_token: accessToken({ sub: user.id, session_id: sessionId }),
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: `rt-${sessionId}`,
          user: { id: user.id },
        });
      }

      if (p === '/auth/v1/user' && method === 'GET') {
        if (gatewayRole(h) === null) return reply(401, { msg: 'invalid api key' });
        const token = (h.Authorization ?? '').replace(/^Bearer /, '');
        const [, payloadB64, sig] = token.split('.');
        if (sig !== 'fakesig' || !payloadB64) return reply(401, { msg: 'invalid JWT' });
        const claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
        if (claims.role !== 'authenticated') return reply(403, { msg: 'not authenticated' });
        const rows = (await db.query('select user_id from auth.sessions where id = $1 and user_id = $2', [claims.session_id, claims.sub])).rows;
        if (!rows.length) return reply(403, { code: 403, error_code: 'session_not_found', msg: 'Session not found' });
        return reply(200, { id: claims.sub });
      }

      if (p.startsWith('/auth/v1/admin/users')) {
        if (gatewayRole(h) !== 'service_role') return reply(401, { msg: 'invalid key' });
        const id = p.split('/')[5];
        if (method === 'POST' && !id) {
          assertEq(body.email_confirm, true, 'email_confirm');
          const exists = (await db.query('select 1 from auth.users where email = $1', [String(body.email).toLowerCase()])).rows;
          if (exists.length) return reply(422, { code: 422, error_code: 'email_exists', msg: 'A user with this email address has already been registered' });
          const [u] = (await db.query('insert into auth.users (email, encrypted_password) values ($1, $2) returning id', [
            String(body.email).toLowerCase(), `fakehash:${body.password}`,
          ])).rows;
          return reply(200, { id: /** @type {any} */ (u).id, email: body.email });
        }
        if (method === 'PUT' && id) {
          await db.query('update auth.users set encrypted_password = $2 where id = $1', [id, `fakehash:${body.password}`]);
          return reply(200, { id });
        }
        if (method === 'DELETE' && id) {
          assertEq(body?.should_soft_delete, false, 'should_soft_delete');
          await db.query('delete from auth.users where id = $1', [id]);
          return reply(200, {});
        }
      }

      // ------------------------------ PostgREST ---------------------------
      if (p.startsWith('/rest/v1/')) {
        if (gatewayRole(h) !== 'service_role') return reply(401, { message: 'Invalid API key' });
        const name = p.slice('/rest/v1/'.length);

        if (name.startsWith('rpc/')) {
          const fn = name.slice(4);
          if (!IDENT.test(fn)) return reply(404, {});
          const entries = Object.entries(body ?? {});
          for (const [k] of entries) if (!IDENT.test(k)) return reply(400, {});
          const args = entries.map(([k], i) => `${k} => $${i + 1}`).join(', ');
          const params = entries.map(([, v]) => v);
          if (SET_RETURNING.has(fn)) return reply(200, await service(`select * from public.${fn}(${args})`, params));
          const [r] = await service(`select public.${fn}(${args}) as r`, params);
          return reply(200, /** @type {any} */ (r).r);
        }

        if (!TABLES.has(name)) return reply(404, { message: 'not found' });
        const sp = url.searchParams;
        if (method === 'GET') {
          const f = filters(sp);
          return reply(200, await service(`select ${cols(sp)} from public.${name} ${f.where}${orderLimit(sp)}`, f.params));
        }
        if (method === 'POST') {
          const keys = Object.keys(body);
          for (const k of keys) if (!IDENT.test(k)) return reply(400, {});
          await service(
            `insert into public.${name} (${keys.map((k) => `"${k}"`).join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`,
            keys.map((k) => body[k]),
          );
          return reply(201, undefined);
        }
        if (method === 'PATCH') {
          if (name === 'profiles' && state.failProfilePatch) return reply(500, { message: 'falha simulada' });
          const f = filters(sp);
          const keys = Object.keys(body);
          for (const k of keys) if (!IDENT.test(k)) return reply(400, {});
          const offset = f.params.length;
          const rows = await service(
            `update public.${name} set ${keys.map((k, i) => `"${k}" = $${offset + i + 1}`).join(', ')} ${f.where} returning id`,
            [...f.params, ...keys.map((k) => body[k])],
          );
          return reply(200, rows);
        }
      }
      return reply(404, { message: `rota falsa inexistente: ${method} ${p}` });
    } catch (err) {
      return reply(400, { code: 'PGRST', message: /** @type {Error} */ (err).message });
    }
  }

  return { fetch: fakeFetch, state };
}

/** @param {unknown} a @param {unknown} b @param {string} what */
function assertEq(a, b, what) {
  if (a !== b) throw new Error(`fake: esperado ${what}=${String(b)}, veio ${String(a)}`);
}
