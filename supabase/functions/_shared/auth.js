// @ts-check
// Identifica quem chama (pelo access token) e aplica as regras de status.
import { ApiError } from './errors.js';
import { decodeJwtPayload } from './crypto.js';

/**
 * @typedef {import('./http.js').Ctx} Ctx
 * @typedef {import('./backend.js').Profile} Profile
 * @typedef {{ id: string, sessionId: string|null, profile: Profile }} Caller
 */

/**
 * Usuário logado ou null. A anon/publishable key (que o front manda quando não
 * há sessão) é reconhecida sem ir ao GoTrue.
 * @param {Ctx} ctx
 * @returns {Promise<Caller|null>}
 */
export async function getCaller(ctx) {
  if (!ctx.token) return null;
  const claims = decodeJwtPayload(ctx.token);
  if (!claims || claims.role !== 'authenticated') return null;
  const user = await ctx.backend.getUser(ctx.token); // assinatura, validade e sessão
  if (!user) return null;
  const profile = await ctx.backend.profileById(user.id);
  if (!profile) return null;
  return { id: user.id, sessionId: typeof claims.session_id === 'string' ? claims.session_id : null, profile };
}

/** @param {Ctx} ctx @returns {Promise<Caller>} */
export async function requireCaller(ctx) {
  const caller = await getCaller(ctx);
  if (!caller) throw new ApiError('forbidden', 'Sua sessão expirou. Entre de novo.');
  return caller;
}

/** @param {Profile} p */
export function requireActive(p) {
  if (p.status === 'pending') throw new ApiError('pending_approval');
  if (p.status === 'disabled') throw new ApiError('account_disabled');
}

/** @param {Profile} p */
export function requirePasswordChanged(p) {
  if (p.must_change_password) throw new ApiError('must_change_password');
}

/**
 * Grava evento de auditoria (melhor esforço: falha no log não derruba a ação,
 * mas fica registrada no log do servidor).
 * @param {Ctx} ctx @param {string} event @param {{ actor?: string|null, target?: string|null }} [ids]
 */
export async function audit(ctx, event, ids = {}) {
  try {
    await ctx.backend.insertAudit({ event, actor_id: ids.actor ?? null, target_id: ids.target ?? null, ip_hash: ctx.ipHash });
  } catch (err) {
    console.error(`falha ao gravar audit ${event}: ${err instanceof Error ? err.message : ''}`);
  }
}

/**
 * Limite por janela fixa (função SQL rate_limit_hit). true = permitido.
 * @param {Ctx} ctx @param {string} bucket @param {string} key @param {number} max @param {number} windowSeconds
 */
export async function rateLimit(ctx, bucket, key, max, windowSeconds) {
  const allowed = await ctx.backend.rpc('rate_limit_hit', {
    p_bucket: bucket, p_key: key, p_max: max, p_window_seconds: windowSeconds,
  });
  return allowed === true;
}
