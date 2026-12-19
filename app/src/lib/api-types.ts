/*
 * Tipos do contrato das Edge Functions (Contrato técnico — Partes 0 e 1).
 * Mudanças no contrato só via líder; front e banco seguem este formato.
 */

export type ApiErrorCode =
  | 'invalid_input'
  | 'invalid_credentials'
  | 'locked'
  | 'pending_approval'
  | 'account_disabled'
  | 'rate_limited'
  | 'forbidden'
  | 'weak_password'
  | 'username_taken'
  | 'must_change_password'
  | 'internal';

export interface ApiError {
  code: ApiErrorCode;
  /** Mensagem em pt-BR, segura para exibir. */
  message: string;
}

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export type Role = 'user' | 'admin';
export type AccountStatus = 'pending' | 'active' | 'disabled';
export type DisabledReason = 'admin' | 'inactivity' | null;

export interface RegisterInput {
  username: string;
  password: string;
  confirmAge: true;
  confirmResponsibility: true;
  acceptTerms: true;
  termsVersion: string;
  /** Honeypot: sempre vazio para pessoas reais. */
  website: '';
  /** Token do Turnstile (só quando o captcha estiver ligado — QA-01). */
  captchaToken?: string;
}

export interface RegisterOutput {
  status: 'pending';
}

export interface LoginInput {
  username: string;
  password: string;
  /** Token do Turnstile (só quando o captcha estiver ligado — QA-01). */
  captchaToken?: string;
}

export interface SessionTokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

export interface ProfileSummary {
  username: string;
  role: Role;
  status: AccountStatus;
  mustChangePassword: boolean;
}

export interface LoginOutput {
  session: SessionTokens;
  profile: ProfileSummary;
}

export interface AdminUser {
  id: string;
  username: string;
  role: Role;
  status: AccountStatus;
  disabledReason: DisabledReason;
  createdAt: string;
  lastSeenAt: string | null;
}

export type AuditEvent =
  | 'login_ok'
  | 'login_fail'
  | 'lockout'
  | 'register'
  | 'activate'
  | 'deactivate'
  | 'temp_password'
  | 'password_change'
  | 'account_delete'
  | 'data_export'
  | 'inactivity_disable';

export interface AuditEntry {
  /** Id numérico em texto; use o último recebido como "before" para paginar. */
  id: string;
  event: AuditEvent;
  actorId: string | null;
  targetId: string | null;
  createdAt: string;
  actorUsername: string | null;
  targetUsername: string | null;
  /** O alvo do evento é uma conta de administrador (destacar falhas). */
  targetIsAdmin: boolean;
  /** Primeiros 8 caracteres do hash do IP (pseudônimo), para agrupar tentativas. */
  ipTag: string | null;
}

export type MessageStatus = 'open' | 'answered' | string;

export interface AdminMessage {
  id: string;
  nickname: string | null;
  message: string;
  status: MessageStatus;
  reply: string | null;
  repliedAt: string | null;
  createdAt: string;
  /** Nome de usuário de quem enviou (null = anônimo). */
  senderUsername: string | null;
}

/** Mensagem vista por quem enviou ("Minhas mensagens"). */
export type MyMessage = Omit<AdminMessage, 'senderUsername'>;

/** JSON de "Baixar meus dados" (format "equilibrio.merk/export"). Baixado como arquivo, sem interpretar. */
export interface ExportedData {
  format: string;
  version: number;
  exportedAt: string;
  [key: string]: unknown;
}

export interface ContactInput {
  nickname?: string;
  message: string;
  website: '';
}
