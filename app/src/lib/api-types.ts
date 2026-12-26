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
  /** Parte 4 (função `share`): 6º aparelho no mesmo link. */
  | 'share_full'
  /** Parte 4: código ou sessão do link que não vale mais (sempre a mesma mensagem). */
  | 'share_expired'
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
  /** Parte 3: mercado onde vai comprar ("Onde vou comprar"); ausente/null = sem mercado. */
  marketId?: string | null;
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
  /**
   * 0020: "Não tem no mercado". Continua na lista, não é pego e não entra no total; nunca é
   * true junto com `checked`. Ausente = false (dados de antes da 0020).
   */
  unavailable?: boolean;
  position: number;
  deletedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Parte 4 (D6): criado/alterado pelo link compartilhado (o dono vê "alterado por …"). */
  shopperMarked?: boolean;
  /** Apelido de quem alterou pelo link (até 30) ou null ("alterado pelo comprador"). */
  shopperNickname?: string | null;
  /** Só no "servidor" simulado: a sessão do comprador que alterou. */
  shopperSessionId?: string | null;
}

/** Linha do retrato da compra (jsonb `purchases.items`, chaves em snake_case como no banco). */
export interface PurchaseItem {
  name: string;
  section: string | null;
  quantity: number;
  unit: Unit;
  price_cents: number | null;
  line_cents: number;
  /** 0020: item "Não tem no mercado" (sem preço; o extrato mostra em "NÃO ENCONTRADOS"). Ausente = false. */
  unavailable?: boolean;
}

export interface Purchase {
  id: string;
  listName: string;
  finishedAt: string;
  totalCents: number;
  limitCents: number | null;
  /** Parte 3: mercado da compra (null se foi sem mercado ou o mercado foi apagado). */
  marketId?: string | null;
  /** Retrato do nome do mercado na hora de finalizar (fica mesmo se ele for apagado). */
  marketName?: string | null;
  items: PurchaseItem[];
}

/* ===== Parte 3 — mercados e preços (contrato: docs/plano-parte-3.md, docs/api.md) ===== */

/** Mercado da própria pessoa (até 30; apagar é definitivo). */
export interface Market {
  id: string;
  name: string;
  /** Observação opcional (ex.: bairro), até 80 caracteres. */
  note: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Preço pago (tabela price_points). Só o "servidor" (banco ou simulado) guarda e lê esses
 * registros: o app nunca os baixa inteiros — usa price_summary e item_suggestions.
 */
export interface PricePoint {
  id: string;
  purchaseId: string;
  marketId: string | null;
  marketName: string | null;
  name: string;
  nameKey: string;
  unit: Unit;
  /** kg para kg/g, L para L/ml; as outras unidades ficam como estão. */
  baseUnit: Unit;
  quantity: number;
  /** Preço por unidade-BASE em centavos (g/ml × 1000). Pode passar de 2³¹ (é seguro até 2⁵³). */
  unitPriceCents: number;
  boughtAt: string;
}

/** Último preço pago de um produto (num mercado ou em qualquer um). */
export interface PaidPrice {
  unitPriceCents: number;
  marketId: string | null;
  marketName: string | null;
  boughtAt: string;
}

/** Uma linha de price_summary: um produto (chave) numa unidade-base. */
export interface PriceSummaryRow {
  nameKey: string;
  baseUnit: Unit;
  /** O mais recente em qualquer mercado (ou sem mercado); `unit` = unidade em que foi comprado. */
  last: PaidPrice & { unit: Unit };
  /** O mais recente em cada mercado que ainda existe, do mais novo para o mais antigo. */
  markets: (PaidPrice & { marketId: string })[];
}

/** Uma sugestão de item_suggestions (nome e unidade da compra mais recente). */
export interface ItemSuggestion {
  name: string;
  unit: Unit;
  times: number;
  lastBoughtAt: string;
}

/** Tudo o que o usuário tem (leitura com select nas 4 tabelas). */
export interface ListsSnapshot {
  lists: ShoppingList[];
  sections: ListSection[];
  items: ListItem[];
  purchases: Purchase[];
  /** Parte 3: mercados da pessoa. */
  markets: Market[];
  /** Só no "servidor" simulado/de teste (o app não baixa os preços pagos). */
  pricePoints?: PricePoint[];
}

/** Operações da RPC apply_list_ops — todas idempotentes. */
export type ListOp =
  | { op: 'list.create'; id: string; name: string; limitCents?: number | null; position?: number; marketId?: string | null }
  | { op: 'list.update'; id: string; name?: string; limitCents?: number | null; position?: number; marketId?: string | null }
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
  /** 0020: true = "Não tem no mercado" (desmarca o pego); false = volta a pendente. Idempotente. */
  | { op: 'item.set_unavailable'; id: string; value: boolean }
  | { op: 'item.delete'; id: string }
  | { op: 'item.restore'; id: string }
  /** marketId ausente = o da lista; null = compra sem mercado; um id = esse, só na compra. */
  | { op: 'list.finalize'; id: string; purchaseId: string; reuse: boolean; marketId?: string | null }
  | { op: 'market.create'; id: string; name: string; note?: string | null; position?: number }
  | { op: 'market.update'; id: string; name?: string; note?: string | null; position?: number }
  | { op: 'market.delete'; id: string }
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
  /** Parte 4 (função `share`): o link ou a sessão não vale mais. */
  | 'share_expired'
  | 'internal';

/** Envelope devolvido pela RPC (sempre como dado, status 200). */
export type ApplyOpsResponse =
  | { ok: true; applied: number; /** Parte 4: o código do link, só na resposta do share.create. */ shareCode?: string }
  | { ok: false; error: { code: ListOpErrorCode; message: string; opIndex: number | null } };

/* ===== Parte 4 — link compartilhado ===== */

/** Ops do DONO que mexem no link: vão sozinhas pela apply_list_ops, SÓ com internet (fora da fila). */
export type ShareOwnerOp = { op: 'share.create'; id: string; listId: string } | { op: 'share.cancel'; listId: string };

export type ShareLinkStatus = 'active' | 'cancelled' | 'expired';

export interface ShareDevice {
  nickname: string | null;
  createdAt: string;
  lastSeenAt: string;
}

/** share_status(list_id): o link mais recente da lista (nunca o código nem hash). */
export interface ShareStatus {
  id: string;
  status: ShareLinkStatus;
  expiresAt: string;
  createdAt: string;
  cancelledAt: string | null;
  expiredAt: string | null;
  sessions: number;
  devices: ShareDevice[];
}

/** Função `share`, ação `open`. */
export interface ShareOpenOutput {
  sessionToken: string;
  expiresAt: string;
}

/** Função `share`, ação `read`: só a lista do link (D5). */
export interface ShareReadOutput {
  list: { id: string; name: string; limitCents: number | null; marketName: string | null };
  sections: { id: string; name: string; position: number }[];
  items: {
    id: string;
    sectionId: string | null;
    name: string;
    quantity: number;
    unit: Unit;
    priceCents: number | null;
    checked: boolean;
    /** 0020 (ausente em servidores antigos = false). */
    unavailable?: boolean;
    position: number;
    updatedAt: string;
  }[];
  expiresAt: string;
}
