// @ts-check
// Camada HTTP comum: POST JSON, envelope { ok, data } | { ok, error }, CORS por
// lista branca, limite de tamanho, cabeçalhos de segurança e erros sem detalhe interno.
import { ApiError, ERRORS } from './errors.js';
import { createBackend } from './backend.js';
import { resolveKeys } from './keys.js';
import { hashIp } from './crypto.js';
import { createCaptcha } from './captcha.js';

export const MAX_BODY_BYTES = 16 * 1024;
const MIN_SALT_LENGTH = 32;

/**
 * @typedef {import('./backend.js').Backend} Backend
 * @typedef {import('./captcha.js').Captcha} Captcha
 * @typedef {{
 *   backend: Backend, ipHash: string, gotrueIp: string, token: string|null,
 *   now: () => number, sleep: (ms: number) => Promise<void>, jitterMs: () => number,
 *   captcha: Captcha,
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

const IP_RE = /^[0-9a-fA-F:.]{2,45}$/;

/**
 * IP do cliente em que dá para confiar (QA-03).
 *
 * O 1º valor do X-Forwarded-For é ESCOLHIDO PELO CLIENTE: o gateway do Supabase
 * (Cloudflare na frente) não o apaga, só ACRESCENTA o IP real à direita. Então:
 *  1. `cf-connecting-ip`: a Cloudflare sobrescreve sempre; um valor forjado pelo
 *     cliente é recusado na borda. É a fonte preferida.
 *  2. Sem ele: o valor na posição `TRUSTED_PROXY_HOPS` contando da DIREITA do
 *     X-Forwarded-For (padrão 1 = o último, que o gateway acrescentou).
 *  3. Sem nada disso: 'unknown' (todos os "sem IP" dividem os mesmos limites).
 * Conferir no projeto hospedado ao publicar (docs/security.md §3.1).
 * @param {Request} req
 * @param {number} [trustedHops]
 */
export function clientIp(req, trustedHops = 1) {
  const cf = req.headers.get('cf-connecting-ip')?.trim();
  if (cf && IP_RE.test(cf)) return cf;
  const hops = (req.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const n = Math.max(1, Math.floor(trustedHops));
  const candidate = hops.length >= n ? hops[hops.length - n] : undefined;
  if (candidate && IP_RE.test(candidate)) return candidate;
  return 'unknown';
}

/**
 * IP PSEUDÔNIMO para o GoTrue (QA-04): um IPv6 de rede privada (fd00::/8)
 * derivado do hash do IP. O GoTrue continua limitando tentativas "por pessoa"
 * (o mesmo IP real gera sempre o mesmo pseudônimo), mas o IP real não vai parar
 * em auth.sessions / auth.audit_log_entries pelas chamadas da Edge Function.
 * @param {string} ipHash 64 hex
 */
export function pseudonymousIp(ipHash) {
  const hex = `fd${ipHash.slice(0, 30)}`;
  return (hex.match(/.{4}/g) ?? []).join(':');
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
 *   maxBodyBytes?: number,
 * }} o
 * @returns {(req: Request) => Promise<Response>}
 */
export function createServer(handler, o) {
  const env = o.env;
  const origins = parseOrigins(env);
  const log = o.log ?? ((m) => console.error(m));
  const salt = env.IP_HASH_SALT ?? '';
  // Chave de serviço: EQ_SERVICE_KEY (secret key nova) ou, na falta,
  // SUPABASE_SERVICE_ROLE_KEY (legada). Pública: EQ_ANON_KEY → SUPABASE_ANON_KEY.
  const keys = resolveKeys(env);
  const configOk = Boolean(env.SUPABASE_URL && keys.serviceKey && salt.length >= MIN_SALT_LENGTH);
  const backend = configOk
    ? createBackend({
        url: /** @type {string} */ (env.SUPABASE_URL),
        serviceKey: /** @type {string} */ (keys.serviceKey),
        anonKey: keys.anonKey,
        fetch: o.fetch,
      })
    : null;
  const now = o.now ?? (() => Date.now());
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const jitterMs = o.jitterMs ?? (() => globalThis.crypto.getRandomValues(new Uint8Array(1))[0] % 100);
  const trustedHops = Number.parseInt(env.TRUSTED_PROXY_HOPS ?? '1', 10) || 1;
  const captcha = createCaptcha(env, o.fetch ?? fetch);
  const maxBody = o.maxBodyBytes ?? MAX_BODY_BYTES;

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
    const sendError = (e) => send(e.status, {
      ok: false,
      error: e.opIndex === undefined ? { code: e.code, message: e.message } : { code: e.code, message: e.message, opIndex: e.opIndex },
    });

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
      log('configuração ausente/inválida: SUPABASE_URL, EQ_SERVICE_KEY (ou SUPABASE_SERVICE_ROLE_KEY) ou IP_HASH_SALT (>= 32 chars)');
      return sendError(new ApiError('internal'));
    }

    let body;
    try {
      const text = await req.text();
      if (new TextEncoder().encode(text).length > maxBody) {
        return sendError(new ApiError('invalid_input', 'Dados grandes demais.'));
      }
      body = JSON.parse(text);
    } catch {
      return sendError(new ApiError('invalid_input'));
    }

    try {
      // O IP real só existe aqui: vira hash (nossas tabelas) e pseudônimo (GoTrue).
      const ipHash = await hashIp(clientIp(req, trustedHops), salt);
      /** @type {Ctx} */
      const ctx = {
        backend, ipHash, gotrueIp: pseudonymousIp(ipHash), token: bearer(req), now, sleep, jitterMs, captcha,
      };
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

/**
 * Ponto de entrada no Deno (index.ts de cada função).
 * @param {Handler} handler @param {{ maxBodyBytes?: number }} [opts]
 */
export function serveDeno(handler, opts = {}) {
  // @ts-ignore — Deno só existe no runtime das Edge Functions.
  const D = globalThis.Deno;
  D.serve(createServer(handler, { env: D.env.toObject(), maxBodyBytes: opts.maxBodyBytes }));
}
