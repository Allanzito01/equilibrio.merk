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
  | 'not_found'
  | 'limit_reached'
  | 'nothing_checked'
  | 'batch_too_large'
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
  /** id da conta (auth.users.id, o `sub` do JWT). Dono do cache/fila das listas (QA-25). */
  userId?: string;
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

/* ===== Parte 2 — listas (contrato: docs/plano-parte-2.md) ===== */

export const UNITS = ['un', 'kg', 'g', 'L', 'ml', 'pacote', 'caixa', 'duzia', 'bandeja'] as const;
export type Unit = (typeof UNITS)[number];

/** Linhas das tabelas, já em camelCase no front (o banco usa snake_case). */
export interface ShoppingList {
  id: string;
  name: string;
  limitCents: number | null;
  position: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListSection {
  id: string;
  listId: string;
  name: string;
  position: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ListItem {
  id: string;
  listId: string;
  sectionId: string | null;
  name: string;
  quantity: number;
  unit: Unit;
  /** Preço POR UNIDADE em centavos (null = sem preço). */
  priceCents: number | null;
  checked: boolean;
  position: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Linha do retrato da compra (jsonb `purchases.items`, chaves em snake_case como no banco). */
export interface PurchaseItem {
  name: string;
  section: string | null;
  quantity: number;
  unit: Unit;
  price_cents: number | null;
  line_cents: number;
}

export interface Purchase {
  id: string;
  listName: string;
  finishedAt: string;
  totalCents: number;
  limitCents: number | null;
  items: PurchaseItem[];
}

/** Tudo o que o usuário tem (leitura com select nas 4 tabelas). */
export interface ListsSnapshot {
  lists: ShoppingList[];
  sections: ListSection[];
  items: ListItem[];
  purchases: Purchase[];
}

/** Operações da RPC apply_list_ops — todas idempotentes. */
export type ListOp =
  | { op: 'list.create'; id: string; name: string; limitCents?: number | null; position?: number }
  | { op: 'list.update'; id: string; name?: string; limitCents?: number | null; position?: number }
  | { op: 'list.delete'; id: string }
  | { op: 'list.restore'; id: string }
  | { op: 'section.create'; id: string; listId: string; name: string; position?: number }
  | { op: 'section.update'; id: string; name?: string; position?: number }
  | { op: 'section.delete'; id: string }
  | { op: 'section.restore'; id: string }
  | {
      op: 'item.create';
      id: string;
      listId: string;
      sectionId?: string | null;
      name: string;
      quantity: number;
      unit: Unit;
      priceCents?: number | null;
      position?: number;
    }
  | {
      op: 'item.update';
      id: string;
      sectionId?: string | null;
      name?: string;
      quantity?: number;
      unit?: Unit;
      priceCents?: number | null;
      checked?: boolean;
      position?: number;
    }
  | { op: 'item.delete'; id: string }
  | { op: 'item.restore'; id: string }
  | { op: 'list.finalize'; id: string; purchaseId: string; reuse: boolean }
  | { op: 'purchase.delete'; id: string }
  | { op: 'trash.empty' };

export type ListOpErrorCode =
  | 'invalid_input'
  | 'forbidden'
  | 'not_found'
  | 'limit_reached'
  | 'nothing_checked'
  /** O lote passaria de 3000 linhas alteradas; opIndex = op que estourou (QA-18). */
  | 'batch_too_large'
  /** Mais de 60 lotes/min (opIndex null, nada aplicado): tentar de novo depois. */
  | 'rate_limited'
  | 'internal';

/** Envelope devolvido pela RPC (sempre como dado, status 200). */
export type ApplyOpsResponse =
  | { ok: true; applied: number }
  | { ok: false; error: { code: ListOpErrorCode; message: string; opIndex: number | null } };
