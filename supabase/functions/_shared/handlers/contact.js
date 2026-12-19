// @ts-check
// contact: "Fale com o administrador" (também sem login) e "minhas mensagens".
import { ApiError } from '../errors.js';
import { MESSAGE_MAX, NICKNAME_MAX, isBot, requireObject, requireText } from '../validate.js';
import { getCaller, rateLimit, requireActive, requireCaller } from '../auth.js';

export const CONTACT_IP_LIMIT = { max: 5, windowSeconds: 3600 };
export const CONTACT_USER_LIMIT = { max: 10, windowSeconds: 86400 };
/**
 * Teto GLOBAL só das mensagens ANÔNIMAS (QA-03, ajustado no QA-14): vale mesmo que o
 * atacante use um IP por requisição. Janela CURTA (5 a cada 10 min, o mesmo ritmo de
 * 30/h) para o canal de recuperação voltar em no máximo 10 minutos depois de um ataque.
 * Quem está logado fica FORA de qualquer teto global: a conta foi aprovada pelo admin
 * e já tem 10/dia por conta e 5/h por conexão, então um ataque anônimo não cala o
 * "Fale com o administrador" de quem está logado.
 */
export const CONTACT_ANON_GLOBAL_LIMIT = { max: 5, windowSeconds: 600 };

/** @type {import('../http.js').Handler} */
export async function contact(body, ctx) {
  const b = requireObject(body);

  if (b.action === 'my_messages') {
    const caller = await requireCaller(ctx);
    requireActive(caller.profile);
    const rows = await ctx.backend.listMessagesBySender(caller.id);
    return (rows ?? []).map((/** @type {any} */ m) => ({
      id: m.id,
      nickname: m.nickname,
      message: m.message,
      status: m.status,
      reply: m.reply,
      repliedAt: m.replied_at,
      createdAt: m.created_at,
    }));
  }
  if (b.action !== undefined) throw new ApiError('invalid_input', 'Ação desconhecida.');

  if (isBot(b.website)) return null; // robô: finge sucesso, nada é gravado
  const message = requireText(b.message, { field: 'mensagem', max: MESSAGE_MAX });
  const nickname = requireText(b.nickname, { field: 'apelido', max: NICKNAME_MAX, optional: true });

  const caller = await getCaller(ctx);
  const senderId = caller && caller.profile.status === 'active' ? caller.id : null;

  if (!(await rateLimit(ctx, 'contact_ip', ctx.ipHash, CONTACT_IP_LIMIT.max, CONTACT_IP_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Muitas mensagens enviadas desta conexão. Tente de novo mais tarde.');
  }
  if (senderId && !(await rateLimit(ctx, 'contact_user', senderId, CONTACT_USER_LIMIT.max, CONTACT_USER_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Você já enviou muitas mensagens hoje. Tente de novo amanhã.');
  }
  if (!senderId && !(await rateLimit(ctx, 'contact_anon_global', 'all', CONTACT_ANON_GLOBAL_LIMIT.max, CONTACT_ANON_GLOBAL_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Muitas mensagens agora. Tente de novo em alguns minutos.');
  }

  await ctx.backend.insertMessage({ sender_id: senderId, nickname, message, ip_hash: ctx.ipHash });
  return null;
}
