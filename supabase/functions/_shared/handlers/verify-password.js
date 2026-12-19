// @ts-check
// Confirma a senha de quem já está logado (troca de senha, exclusão de conta),
// respeitando o mesmo bloqueio de 5 falhas / 15 min do login.
import { ApiError } from '../errors.js';
import { isPasswordShape, syntheticEmail } from '../validate.js';
import { audit } from '../auth.js';

/**
 * @param {import('../http.js').Ctx} ctx
 * @param {import('../auth.js').Caller} caller
 * @param {unknown} password
 * @param {string} field nome do campo para a mensagem
 */
export async function verifyPassword(ctx, caller, password, field) {
  if (!isPasswordShape(password)) throw new ApiError('invalid_input', `Informe ${field}.`);
  const { backend } = ctx;
  const username = caller.profile.username;
  if (await backend.rpc('login_lock_status', { p_username: username, p_ip_hash: ctx.ipHash })) {
    throw new ApiError('locked');
  }
  const grant = await backend.passwordGrant(syntheticEmail(username), /** @type {string} */ (password), {
    forwardedIp: ctx.gotrueIp,
    adminBearer: ctx.captcha.enabled,
  });
  if (grant.ok) return grant.session; // a sessão extra criada aqui é encerrada pelo chamador
  if (grant.reason === 'invalid') {
    const lockedUntil = await backend.rpc('login_register_failure', { p_username: username, p_ip_hash: ctx.ipHash });
    await audit(ctx, 'login_fail', { actor: caller.id, target: caller.id });
    if (lockedUntil) {
      await audit(ctx, 'lockout', { target: caller.id });
      throw new ApiError('locked');
    }
    throw new ApiError('invalid_credentials', 'Senha incorreta.');
  }
  if (grant.reason === 'rate_limited') throw new ApiError('rate_limited');
  throw new ApiError('internal');
}
