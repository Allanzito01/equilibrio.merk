// @ts-check
// admin: painel do administrador. Papel conferido NO SERVIDOR a cada chamada.
import { ApiError } from '../errors.js';
import { MESSAGE_MAX, requireObject, requireText, requireUuid } from '../validate.js';
import { audit, requireCaller } from '../auth.js';
import { generateTempPassword } from '../crypto.js';

export const AUDIT_DEFAULT_LIMIT = 50;
export const AUDIT_MAX_LIMIT = 200;

/** @type {import('../http.js').Handler} */
export async function admin(body, ctx) {
  const caller = await requireCaller(ctx);
  // Antes de olhar o corpo: quem não é admin ativo não aprende nada.
  if (caller.profile.role !== 'admin' || caller.profile.status !== 'active') throw new ApiError('forbidden');
  if (caller.profile.must_change_password) throw new ApiError('must_change_password');
  const b = requireObject(body);
  const { backend } = ctx;

  /** Alvo gerenciável: existe e não é admin (admins só pelo script). @param {unknown} raw */
  async function target(raw) {
    const id = requireUuid(raw, 'userId');
    const p = await backend.profileById(id);
    if (!p) throw new ApiError('invalid_input', 'Usuário não encontrado.');
    if (p.role === 'admin') throw new ApiError('forbidden', 'Contas de administrador só são gerenciadas pelo script.');
    return p;
  }

  switch (b.action) {
    case 'list_users': {
      const rows = await backend.listProfiles();
      return rows.map((p) => ({
        id: p.id,
        username: p.username,
        role: p.role,
        status: p.status,
        disabledReason: p.disabled_reason,
        createdAt: p.created_at,
        lastSeenAt: p.last_seen_at,
      }));
    }

    case 'activate': {
      const p = await target(b.userId);
      if (p.status !== 'active') {
        await backend.updateProfile(p.id, { status: 'active', disabled_reason: null });
        await audit(ctx, 'activate', { actor: caller.id, target: p.id });
      }
      return null;
    }

    case 'deactivate': {
      const p = await target(b.userId);
      if (p.status !== 'disabled' || p.disabled_reason !== 'admin') {
        await backend.updateProfile(p.id, { status: 'disabled', disabled_reason: 'admin' });
      }
      // Derruba todas as sessões na hora (o RLS por status já barra o token restante).
      await backend.rpc('admin_revoke_sessions', { p_user_id: p.id });
      await audit(ctx, 'deactivate', { actor: caller.id, target: p.id });
      return null;
    }

    case 'temp_password': {
      const p = await target(b.userId);
      const tempPassword = generateTempPassword();
      await backend.adminUpdatePassword(p.id, tempPassword);
      await backend.updateProfile(p.id, { must_change_password: true });
      await backend.rpc('admin_revoke_sessions', { p_user_id: p.id });
      await audit(ctx, 'temp_password', { actor: caller.id, target: p.id });
      return { tempPassword }; // exibida UMA vez; não fica guardada em lugar nenhum
    }

    case 'delete_user': {
      // QA-05: "Recusar cadastro" (pendente) e "Excluir conta" (demais). Nunca admin.
      const p = await target(b.userId);
      // Mesmo registro e mesma cascata do account.delete (Política, item 6).
      await audit(ctx, 'account_delete', { actor: caller.id, target: p.id });
      await backend.adminDeleteUser(p.id);
      return null;
    }

    case 'audit': {
      let limit = AUDIT_DEFAULT_LIMIT;
      if (b.limit !== undefined) {
        if (!Number.isInteger(b.limit) || /** @type {number} */ (b.limit) < 1) throw new ApiError('invalid_input', 'limit inválido.');
        limit = Math.min(/** @type {number} */ (b.limit), AUDIT_MAX_LIMIT);
      }
      let before = null;
      if (b.before !== undefined && b.before !== null && b.before !== '') {
        if (typeof b.before !== 'string' || !/^[1-9][0-9]{0,17}$/.test(b.before)) {
          throw new ApiError('invalid_input', 'before inválido (use o id do último evento recebido).');
        }
        before = b.before;
      }
      const rows = await backend.rpc('admin_audit_feed', { p_limit: limit, p_before: before });
      return (rows ?? []).map((/** @type {any} */ r) => ({
        id: String(r.id),
        event: r.event,
        actorId: r.actor_id,
        targetId: r.target_id,
        createdAt: r.created_at,
        actorUsername: r.actor_username,
        targetUsername: r.target_username,
        targetIsAdmin: r.target_role === 'admin',
        ipTag: typeof r.ip_hash === 'string' ? r.ip_hash.slice(0, 8) : null,
      }));
    }

    case 'messages': {
      const rows = await backend.rpc('admin_messages_feed', { p_limit: 200 });
      return (rows ?? []).map((/** @type {any} */ r) => ({
        id: r.id,
        nickname: r.nickname,
        message: r.message,
        status: r.status,
        reply: r.reply,
        repliedAt: r.replied_at,
        createdAt: r.created_at,
        senderUsername: r.sender_username,
      }));
    }

    case 'reply_message': {
      const id = requireUuid(b.messageId, 'messageId');
      const reply = requireText(b.reply, { field: 'resposta', max: MESSAGE_MAX });
      const n = await backend.updateMessage(id, {
        reply,
        status: 'answered',
        replied_at: new Date(ctx.now()).toISOString(),
        replied_by: caller.id,
      });
      if (n === 0) throw new ApiError('invalid_input', 'Mensagem não encontrada.');
      return null;
    }

    default:
      throw new ApiError('invalid_input', 'Ação desconhecida.');
  }
}
