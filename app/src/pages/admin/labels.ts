import type { AdminUser, AuditEntry, AuditEvent } from '../../lib/api-types';
import type { BadgeVariant } from '../../components/Badge';
import { isMockEnabled } from '../../lib/api';

export const EVENT_LABEL: Record<AuditEvent, string> = {
  login_ok: 'Entrada com sucesso',
  login_fail: 'Tentativa de entrada com senha errada',
  lockout: 'Bloqueio por muitas tentativas erradas',
  register: 'Novo cadastro',
  activate: 'Conta ativada',
  deactivate: 'Conta desativada',
  temp_password: 'Senha provisória gerada',
  password_change: 'Senha trocada',
  account_delete: 'Conta excluída',
  data_export: 'Dados baixados',
  inactivity_disable: 'Conta desativada por falta de uso',
};

/**
 * Registro de EXEMPLO semeado pelo modo simulado (`sample: true` em mock-store). Só vale com o modo
 * simulado ligado: o contrato real da API não tem esse campo e, em produção, isto é sempre falso.
 */
export function isSampleEntry(e: AuditEntry): boolean {
  return isMockEnabled() && (e as AuditEntry & { sample?: unknown }).sample === true;
}

/** Falhas de entrada na conta de administrador merecem destaque (registros de exemplo não contam). */
export function isAdminAlert(e: AuditEntry): boolean {
  return e.targetIsAdmin && (e.event === 'login_fail' || e.event === 'lockout') && !isSampleEntry(e);
}

export function statusBadge(user: AdminUser): { variant: BadgeVariant; label: string } {
  if (user.status === 'active') return { variant: 'success', label: 'Ativa' };
  if (user.status === 'pending') return { variant: 'warning', label: 'Aguardando aprovação' };
  return {
    variant: 'danger',
    label: user.disabledReason === 'inactivity' ? 'Desativada (sem uso)' : 'Desativada',
  };
}

const ORDER: Record<AdminUser['status'], number> = { pending: 0, active: 1, disabled: 2 };

/** Pendentes primeiro; depois ativas; depois desativadas; em cada grupo, por nome. */
export function sortUsers(users: AdminUser[]): AdminUser[] {
  return [...users].sort((a, b) => ORDER[a.status] - ORDER[b.status] || a.username.localeCompare(b.username));
}
