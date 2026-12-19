// @ts-check
// Camada HTTP comum: POST JSON, envelope { ok, data } | { ok, error }, CORS por
// lista branca, limite de tamanho, cabeçalhos de segurança e erros sem detalhe interno.
import { ApiError, ERRORS } from './errors.js';
import { createBackend } from './backend.js';
import { hashIp } from './crypto.js';

export const MAX_BODY_BYTES = 16 * 1024;
const MIN_SALT_LENGTH = 32;

/**
 * @typedef {import('./backend.js').Backend} Backend
 * @typedef {{
 *   backend: Backend, ip: string, ipHash: string, token: string|null,
 *   now: () => number, sleep: (ms: number) => Promise<void>, jitterMs: () => number,
 * }} Ctx
 * @typedef {(body: unknown, ctx: Ctx) => Promise<unknown>} Handler
 */

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

/** @param {Record<string, string|undefined>} env */
function parseOrigins(env) {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

/** IP do cliente (o gateway do Supabase põe o IP real no início do X-Forwarded-For). @param {Request} req */
export function clientIp(req) {
  const xff = req.headers.get('x-forwarded-for');
  const first = xff?.split(',')[0]?.trim();
  const ip = first || req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'unknown';
  return ip.slice(0, 64);
}

/** @param {Request} req */
function bearer(req) {
  const h = req.headers.get('authorization') ?? '';
  const m = /^Bearer\s+(\S{1,4096})$/i.exec(h);
  return m ? m[1] : null;
}

/**
 * Cria o handler HTTP de uma Edge Function.
 * @param {Handler} handler
 * @param {{
 *   env: Record<string, string|undefined>,
 *   fetch?: typeof fetch,
 *   now?: () => number,
 *   sleep?: (ms: number) => Promise<void>,
 *   jitterMs?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 * @returns {(req: Request) => Promise<Response>}
 */
export function createServer(handler, o) {
  const env = o.env;
  const origins = parseOrigins(env);
  const log = o.log ?? ((m) => console.error(m));
  const salt = env.IP_HASH_SALT ?? '';
  const configOk = Boolean(env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY && salt.length >= MIN_SALT_LENGTH);
  const backend = configOk
    ? createBackend({
        url: /** @type {string} */ (env.SUPABASE_URL),
        serviceKey: /** @type {string} */ (env.SUPABASE_SERVICE_ROLE_KEY),
        anonKey: env.SUPABASE_ANON_KEY,
        fetch: o.fetch,
      })
    : null;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const jitterMs = o.jitterMs ?? (() => globalThis.crypto.getRandomValues(new Uint8Array(1))[0] % 100);

  return async (req) => {
    const origin = req.headers.get('origin');
    const originAllowed = origin !== null && origins.includes(origin.replace(/\/+$/, ''));
    /** @type {Record<string, string>} */
    const headers = { ...BASE_HEADERS, Vary: 'Origin' };
    if (originAllowed && origin) {
      headers['Access-Control-Allow-Origin'] = origin;
      headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type, x-client-info';
      headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
      headers['Access-Control-Max-Age'] = '600';
    }

    /** @param {number} status @param {unknown} payload */
    const send = (status, payload) => new Response(JSON.stringify(payload), { status, headers });
    /** @param {ApiError} e */
    const sendError = (e) => send(e.status, { ok: false, error: { code: e.code, message: e.message } });

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: originAllowed ? 204 : 403, headers });
    }
    // Navegador de outra origem: recusa no servidor também (não só pelo CORS).
    if (origin !== null && !originAllowed) return sendError(new ApiError('forbidden'));
    if (req.method !== 'POST') return sendError(new ApiError('invalid_input', 'Método não permitido.'));
    if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      return sendError(new ApiError('invalid_input', 'Envie os dados em JSON.'));
    }
    if (!backend) {
      log('configuração ausente/inválida: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY ou IP_HASH_SALT (>= 32 chars)');
      return sendError(new ApiError('internal'));
    }

    let body;
    try {
      const text = await req.text();
      if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
        return sendError(new ApiError('invalid_input', 'Dados grandes demais.'));
      }
      body = JSON.parse(text);
    } catch {
      return sendError(new ApiError('invalid_input'));
    }

    try {
      const ip = clientIp(req);
      const ctx = { backend, ip, ipHash: await hashIp(ip, salt), token: bearer(req), now, sleep, jitterMs };
      const data = await handler(body, ctx);
      return send(200, { ok: true, data: data ?? null });
    } catch (err) {
      if (err instanceof ApiError) return sendError(err);
      // Só o tipo/mensagem técnica vai para o log do servidor; nunca o corpo da requisição.
      log(`erro interno: ${err instanceof Error ? `${err.name}: ${err.message}` : 'desconhecido'}`);
      return send(ERRORS.internal.status, { ok: false, error: { code: 'internal', message: ERRORS.internal.message } });
    }
  };
}

/** Ponto de entrada no Deno (index.ts de cada função). @param {Handler} handler */
export function serveDeno(handler) {
  // @ts-ignore — Deno só existe no runtime das Edge Functions.
  const D = globalThis.Deno;
  D.serve(createServer(handler, { env: D.env.toObject() }));
}
