// @ts-check
// login: bloqueio por tentativas, mensagem genérica e tempo de resposta mínimo
// (usuário inexistente e senha errada são indistinguíveis por conteúdo e tempo).
import { ApiError } from '../errors.js';
import { isPasswordShape, normalizeUsername, requireObject, syntheticEmail } from '../validate.js';
import { audit } from '../auth.js';
import { CAPTCHA_MESSAGE } from '../captcha.js';

/** Toda resposta do login leva pelo menos isto (+ 0–99 ms aleatórios). */
export const LOGIN_MIN_MS = 700;

/** @type {import('../http.js').Handler} */
export async function login(body, ctx) {
  const started = ctx.now();
  try {
    return await doLogin(body, ctx);
  } finally {
    const wait = LOGIN_MIN_MS + ctx.jitterMs() - (ctx.now() - started);
    if (wait > 0) await ctx.sleep(wait);
  }
}

/** @type {import('../http.js').Handler} */
async function doLogin(body, ctx) {
  const b = requireObject(body);
  if (typeof b.username !== 'string' || b.username.length > 100 || !isPasswordShape(b.password)) {
    throw new ApiError('invalid_input', 'Informe usuário e senha.');
  }
  const password = /** @type {string} */ (b.password);
  // QA-01: com CAPTCHA_ENABLED=true o token é obrigatório e vai para o GoTrue.
  const captchaToken = ctx.captcha.tokenFrom(b);
  // Chave do bloqueio: o que foi digitado, normalizado (vale também para nomes inexistentes).
  const lockKey = b.username.trim().toLowerCase() || '-';
  const { backend } = ctx;

  if (await backend.rpc('login_lock_status', { p_username: lockKey, p_ip_hash: ctx.ipHash })) {
    throw new ApiError('locked');
  }

  const username = normalizeUsername(b.username);
  // Mesmo trabalho para quem existe e quem não existe: busca + password grant.
  const known = username ? await backend.profileByUsername(username) : null;
  const grant = username
    ? await backend.passwordGrant(syntheticEmail(username), password, { forwardedIp: ctx.gotrueIp, captchaToken })
    : /** @type {const} */ ({ ok: false, reason: 'invalid' });

  if (!grant.ok) {
    if (grant.reason === 'invalid') {
      const lockedUntil = await backend.rpc('login_register_failure', { p_username: lockKey, p_ip_hash: ctx.ipHash });
      await audit(ctx, 'login_fail', { target: known?.id ?? null });
      if (lockedUntil) {
        await audit(ctx, 'lockout', { target: known?.id ?? null });
        throw new ApiError('locked');
      }
      throw new ApiError('invalid_credentials');
    }
    if (grant.reason === 'inactive' && known && known.status !== 'active') {
      // O hook só recusa DEPOIS de conferir a senha: aqui a senha estava certa.
      await backend.rpc('login_register_success', { p_username: lockKey, p_ip_hash: ctx.ipHash });
      throw new ApiError(known.status === 'pending' ? 'pending_approval' : 'account_disabled');
    }
    if (grant.reason === 'captcha') throw new ApiError('invalid_input', CAPTCHA_MESSAGE);
    if (grant.reason === 'rate_limited') throw new ApiError('rate_limited');
    throw new ApiError('internal');
  }

  const { session } = grant;
  const profile = await backend.profileById(session.user.id);
  await backend.rpc('login_register_success', { p_username: lockKey, p_ip_hash: ctx.ipHash });
  if (!profile || profile.status !== 'active') {
    // Sem o hook ligado o GoTrue entrega a sessão: derruba na hora.
    await backend.rpc('admin_revoke_sessions', { p_user_id: session.user.id });
    if (!profile) throw new ApiError('internal');
    throw new ApiError(profile.status === 'pending' ? 'pending_approval' : 'account_disabled');
  }

  await backend.updateProfile(profile.id, { last_seen_at: new Date(ctx.now()).toISOString() });
  await audit(ctx, 'login_ok', { actor: profile.id, target: profile.id });
  return {
    session: { access_token: session.access_token, refresh_token: session.refresh_token, expires_at: session.expires_at },
    profile: {
      username: profile.username,
      role: profile.role,
      status: profile.status,
      mustChangePassword: profile.must_change_password,
    },
  };
}
