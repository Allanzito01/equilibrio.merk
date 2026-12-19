// @ts-check
// register: cria conta 'pending' (só o admin ativa).
import { ApiError } from '../errors.js';
import { isBot, requireObject, requireStrongPassword, requireUsername, syntheticEmail } from '../validate.js';
import { audit, rateLimit } from '../auth.js';

/** Versão vigente dos Termos/Política (docs/legal/*.md). Teste garante que bate com os arquivos. */
export const CURRENT_TERMS_VERSION = '1.0';
export const REGISTER_IP_LIMIT = { max: 5, windowSeconds: 3600 };
/** Teto GLOBAL (QA-03): vale mesmo que o atacante forje um IP por requisição. */
export const REGISTER_GLOBAL_LIMIT = { max: 30, windowSeconds: 3600 };
export const PENDING_CAP = 20;

/** @type {import('../http.js').Handler} */
export async function register(body, ctx) {
  const b = requireObject(body);
  // Honeypot: robô recebe a mesma resposta de sucesso, sem nada ser criado.
  if (isBot(b.website)) return { status: 'pending' };

  const username = requireUsername(b.username);
  if (b.confirmAge !== true || b.confirmResponsibility !== true || b.acceptTerms !== true) {
    throw new ApiError('invalid_input', 'Marque as três confirmações para continuar.');
  }
  if (b.termsVersion !== CURRENT_TERMS_VERSION) {
    throw new ApiError('invalid_input', 'Os Termos foram atualizados. Recarregue a página e aceite a versão atual.');
  }
  const password = requireStrongPassword(b.password, { username });
  // QA-01 (desligado por padrão): a admin API ignora CAPTCHA, então a função confere.
  await ctx.captcha.verify(ctx.captcha.tokenFrom(b));

  if (!(await rateLimit(ctx, 'register_ip', ctx.ipHash, REGISTER_IP_LIMIT.max, REGISTER_IP_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Muitos cadastros feitos desta conexão. Tente de novo mais tarde.');
  }
  if (!(await rateLimit(ctx, 'register_global', 'all', REGISTER_GLOBAL_LIMIT.max, REGISTER_GLOBAL_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Muitos cadastros agora. Tente de novo mais tarde.');
  }
  const pending = Number(await ctx.backend.rpc('count_pending_profiles', {}));
  if (!(pending < PENDING_CAP)) {
    throw new ApiError('rate_limited', 'Muitos cadastros aguardando aprovação. Tente de novo mais tarde.');
  }

  const created = await ctx.backend.adminCreateUser(syntheticEmail(username), password);
  if (!created.ok) {
    if (created.reason === 'exists') throw new ApiError('username_taken');
    if (created.reason === 'weak') throw new ApiError('weak_password');
    throw new ApiError('internal');
  }

  const nowIso = new Date(ctx.now()).toISOString();
  try {
    await ctx.backend.updateProfile(created.id, {
      terms_version: CURRENT_TERMS_VERSION,
      terms_accepted_at: nowIso,
      age_confirmed_at: nowIso,
      responsibility_confirmed_at: nowIso,
    });
  } catch (err) {
    // Sem o aceite registrado a conta não pode existir: desfaz.
    await ctx.backend.adminDeleteUser(created.id).catch(() => {});
    throw err;
  }
  await audit(ctx, 'register', { actor: created.id, target: created.id });
  return { status: 'pending' };
}
