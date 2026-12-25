// @ts-check
// account: trocar senha, baixar meus dados, excluir conta.
import { ApiError } from '../errors.js';
import { ADMIN_MIN_PASSWORD, USER_MIN_PASSWORD, requireObject, requireStrongPassword } from '../validate.js';
import { audit, requireActive, requireCaller, requirePasswordChanged } from '../auth.js';
import { verifyPassword } from './verify-password.js';

export const EXPORT_FORMAT = 'equilibrio.merk/export';
export const EXPORT_VERSION = 1;

/** @type {import('../http.js').Handler} */
export async function account(body, ctx) {
  const caller = await requireCaller(ctx);
  requireActive(caller.profile);
  const b = requireObject(body);
  const { backend } = ctx;

  if (b.action === 'change_password') {
    const minimum = caller.profile.role === 'admin' ? ADMIN_MIN_PASSWORD : USER_MIN_PASSWORD;
    if (typeof b.newPassword === 'string' && b.newPassword === b.currentPassword) {
      throw new ApiError('weak_password', 'A nova senha precisa ser diferente da atual.');
    }
    const newPassword = requireStrongPassword(b.newPassword, { username: caller.profile.username, min: minimum });
    await verifyPassword(ctx, caller, b.currentPassword, 'a senha atual');
    await backend.adminUpdatePassword(caller.id, newPassword);
    await backend.updateProfile(caller.id, { must_change_password: false });
    // Encerra TODAS as outras sessões (inclusive a criada para conferir a senha); mantém a atual.
    await backend.rpc('admin_revoke_other_sessions', { p_user_id: caller.id, p_keep_session_id: caller.sessionId });
    await audit(ctx, 'password_change', { actor: caller.id, target: caller.id });
    return null;
  }

  // Com senha provisória, só a troca de senha é permitida.
  requirePasswordChanged(caller.profile);

  if (b.action === 'export') {
    const p = caller.profile;
    const [messages, events, shopping] = await Promise.all([
      backend.listMessagesBySender(caller.id),
      backend.auditForTarget(caller.id),
      // Parte 2: listas (com sublistas e itens, inclusive os da lixeira) e compras,
      // numa chamada só (sem o teto de linhas do PostgREST). Migration 0012.
      // Parte 3: mercados e preços pagos (migration 0015).
      // Parte 4: links compartilhados e marcas do comprador (migration 0017).
      backend.rpc('export_lists', { p_owner: caller.id }),
    ]);
    await audit(ctx, 'data_export', { actor: caller.id, target: caller.id });
    return {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      exportedAt: new Date(ctx.now()).toISOString(),
      account: {
        username: p.username,
        role: p.role,
        status: p.status,
        createdAt: p.created_at,
        lastSeenAt: p.last_seen_at,
        termsVersion: p.terms_version,
        termsAcceptedAt: p.terms_accepted_at,
        ageConfirmedAt: p.age_confirmed_at,
        responsibilityConfirmedAt: p.responsibility_confirmed_at,
      },
      messages: (messages ?? []).map((/** @type {any} */ m) => ({
        nickname: m.nickname,
        message: m.message,
        status: m.status,
        reply: m.reply,
        repliedAt: m.replied_at,
        createdAt: m.created_at,
      })),
      securityEvents: (events ?? []).map((/** @type {any} */ e) => ({ event: e.event, createdAt: e.created_at })),
      lists: shopping?.lists ?? [],
      purchases: shopping?.purchases ?? [],
      // Parte 3 (formato 1, só campos novos): mercados e preços pagos.
      markets: shopping?.markets ?? [],
      pricePoints: shopping?.pricePoints ?? [],
      // Parte 4 (formato 1, só campos novos): links compartilhados, sem hash nem token.
      shareLinks: shopping?.shareLinks ?? [],
      // 0019: grupos automáticos (memória item → grupo).
      itemCategories: shopping?.itemCategories ?? [],
    };
  }

  if (b.action === 'delete') {
    if (caller.profile.role === 'admin') {
      throw new ApiError('forbidden', 'A conta de administrador não pode ser excluída por aqui.');
    }
    await verifyPassword(ctx, caller, b.password, 'sua senha');
    // O evento fica só com ids pseudônimos + ip_hash (Política, item 6).
    await audit(ctx, 'account_delete', { actor: caller.id, target: caller.id });
    // Apaga auth.users => cascata apaga profile, mensagens e sessões.
    await backend.adminDeleteUser(caller.id);
    return null;
  }

  throw new ApiError('invalid_input', 'Ação desconhecida.');
}
