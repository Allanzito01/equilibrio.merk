import type {
  ApiErrorCode,
  ApiResult,
  ApplyOpsResponse,
  ItemSuggestion,
  ListOp,
  ListsSnapshot,
  PriceSummaryRow,
  ShareOpenOutput,
  ShareReadOutput,
  ShareStatus,
} from './api-types';
import type { FunctionName } from './api';
import {
  MOCK_PASSWORD,
  addAudit,
  getMockSessionUserId,
  loadDb,
  saveDb,
  setMockSessionUserId,
  uuid,
  SHARE_DAYS,
  type MockCategory,
  type MockDb,
  type MockShareLink,
  type MockShareSession,
  type MockUser,
} from './mock-store';
import { applyOps, cleanName, emptySnapshot, isLiveItem, MAX_ROWS_PER_BATCH, OpError } from './lists/ops';
import { itemKey, priceSummaryFrom, ReadInputError, suggestionsFrom } from './lists/prices';
import { categoryName, learnFromOps, type CategoryRow } from './categories/group';
import { USERNAME_MAX, USERNAME_MIN, USERNAME_PATTERN } from './validation';

/*
 * Respostas SIMULADAS que imitam as Edge Functions (mesmas regras principais), para desenvolver
 * e testar as telas sem servidor. Só carregado com VITE_API_MOCK=true fora do modo produção.
 *
 * Contas de exemplo — senha "senha-de-teste-123" (admin: "senha-admin-de-teste-123"):
 *   ana (ativa) · admin (administrador) · pendente (aguardando) · desativado · trocar (senha provisória)
 */

export { MOCK_PASSWORD };

class MockError extends Error {
  constructor(
    public code: ApiErrorCode,
    message?: string,
  ) {
    super(message ?? '');
  }
}

const COMMON = new Set(['1234567890', '12345678910', 'senha12345', 'password123', 'qwertyuiop', '0987654321', 'abcdefghij']);

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

function strongPassword(password: unknown, username: string, min: number): string {
  if (typeof password !== 'string' || password.length < min) {
    throw new MockError('weak_password', `A senha precisa ter pelo menos ${min} caracteres.`);
  }
  if (new TextEncoder().encode(password).length > 72) throw new MockError('weak_password', 'A senha pode ter no máximo 72 bytes.');
  if (new Set(password).size < 4) throw new MockError('weak_password', 'Use pelo menos 4 caracteres diferentes.');
  if (COMMON.has(password.toLowerCase()) || password.toLowerCase().includes(username)) {
    throw new MockError('weak_password', 'Essa senha é fácil de adivinhar. Escolha outra.');
  }
  return password;
}

function caller(db: MockDb): MockUser {
  const id = getMockSessionUserId();
  const user = db.users.find((u) => u.id === id);
  if (!user) throw new MockError('forbidden', 'Sua sessão expirou. Entre de novo.');
  if (user.status === 'disabled') throw new MockError('account_disabled');
  if (user.status === 'pending') throw new MockError('pending_approval');
  return user;
}

function handle(name: FunctionName, body: unknown, db: MockDb): unknown {
  const action = field(body, 'action');
  switch (name) {
    case 'register': {
      if (field(body, 'website')) return { status: 'pending' }; // honeypot: finge sucesso
      const username = String(field(body, 'username') ?? '').trim().toLowerCase();
      if (username.length < USERNAME_MIN || username.length > USERNAME_MAX || !USERNAME_PATTERN.test(username)) {
        throw new MockError('invalid_input', 'Nome de usuário inválido.');
      }
      if (field(body, 'confirmAge') !== true || field(body, 'confirmResponsibility') !== true || field(body, 'acceptTerms') !== true) {
        throw new MockError('invalid_input', 'Marque as três caixas obrigatórias.');
      }
      if (field(body, 'termsVersion') !== '1.1') throw new MockError('invalid_input', 'Versão dos Termos desatualizada. Recarregue a página.');
      const password = strongPassword(field(body, 'password'), username, 10);
      if (db.users.some((u) => u.username === username)) throw new MockError('username_taken');
      const user: MockUser = {
        id: uuid(db), username, role: 'user', status: 'pending', disabledReason: null,
        createdAt: new Date().toISOString(), lastSeenAt: null, password, mustChangePassword: false,
      };
      db.users.push(user);
      addAudit(db, 'register', user, user);
      return { status: 'pending' };
    }

    case 'login': {
      const username = String(field(body, 'username') ?? '').trim().toLowerCase();
      const password = String(field(body, 'password') ?? '');
      if (!username || !password) throw new MockError('invalid_input', 'Informe usuário e senha.');
      const lock = db.failures[username];
      if (lock && lock.lockedUntil > Date.now()) throw new MockError('locked');
      const user = db.users.find((u) => u.username === username);
      if (!user || user.password !== password) {
        const f = db.failures[username] ?? { count: 0, lockedUntil: 0 };
        f.count += 1;
        if (f.count >= 5) {
          f.lockedUntil = Date.now() + 15 * 60_000;
          f.count = 0;
          addAudit(db, 'lockout', null, user ?? null);
        } else {
          addAudit(db, 'login_fail', null, user ?? null);
        }
        db.failures[username] = f;
        throw new MockError(f.lockedUntil > Date.now() ? 'locked' : 'invalid_credentials');
      }
      db.failures = Object.fromEntries(Object.entries(db.failures).filter(([name]) => name !== username));
      if (user.status === 'pending') throw new MockError('pending_approval');
      if (user.status === 'disabled') throw new MockError('account_disabled');
      user.lastSeenAt = new Date().toISOString();
      addAudit(db, 'login_ok', user, user);
      setMockSessionUserId(user.id);
      return {
        session: { access_token: `mock-${user.id}`, refresh_token: 'mock-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600 },
        profile: { username: user.username, role: user.role, status: user.status, mustChangePassword: user.mustChangePassword },
      };
    }

    case 'account': {
      const me = caller(db);
      if (action === 'change_password') {
        const current = field(body, 'currentPassword');
        const next = field(body, 'newPassword');
        if (typeof next === 'string' && next === current) throw new MockError('weak_password', 'A nova senha precisa ser diferente da atual.');
        strongPassword(next, me.username, me.role === 'admin' ? 14 : 10);
        if (current !== me.password) throw new MockError('invalid_credentials', 'A senha atual não confere.');
        me.password = next as string;
        me.mustChangePassword = false;
        addAudit(db, 'password_change', me, me);
        return null;
      }
      if (me.mustChangePassword) throw new MockError('must_change_password');
      if (action === 'export') {
        addAudit(db, 'data_export', me, me);
        return {
          format: 'equilibrio.merk/export',
          version: 1,
          exportedAt: new Date().toISOString(),
          account: { username: me.username, role: me.role, status: me.status, createdAt: me.createdAt, lastSeenAt: me.lastSeenAt, termsVersion: '1.1' },
          messages: db.messages.filter((m) => m.senderId === me.id).map(({ senderId: _s, senderUsername: _u, id: _i, ...m }) => m),
          securityEvents: db.audit.filter((e) => e.targetId === me.id).map((e) => ({ event: e.event, createdAt: e.createdAt })),
          ...exportLists(db.lists[me.id] ?? emptySnapshot()), // listas, sublistas, itens, compras, mercados e preços
          itemCategories: categoryRows(db, me.id), // grupos automáticos (0019)
        };
      }
      if (action === 'delete') {
        if (me.role === 'admin') throw new MockError('forbidden', 'A conta de administrador não pode ser excluída por aqui.');
        if (field(body, 'password') !== me.password) throw new MockError('invalid_credentials', 'A senha não confere.');
        addAudit(db, 'account_delete', me, me);
        db.users = db.users.filter((u) => u.id !== me.id);
        db.messages = db.messages.filter((m) => m.senderId !== me.id);
        db.lists = Object.fromEntries(Object.entries(db.lists).filter(([owner]) => owner !== me.id));
        if (db.categories) db.categories = Object.fromEntries(Object.entries(db.categories).filter(([owner]) => owner !== me.id));
        setMockSessionUserId(null);
        return null;
      }
      throw new MockError('invalid_input', 'Ação desconhecida.');
    }

    case 'admin': {
      const me = caller(db);
      if (me.role !== 'admin') throw new MockError('forbidden');
      if (me.mustChangePassword) throw new MockError('must_change_password');
      const target = () => {
        const t = db.users.find((u) => u.id === field(body, 'userId'));
        if (!t) throw new MockError('invalid_input', 'Usuário não encontrado.');
        if (t.role === 'admin') throw new MockError('forbidden', 'Contas de administrador só são gerenciadas pelo script.');
        return t;
      };
      switch (action) {
        case 'list_users':
          return db.users.map(({ password: _p, mustChangePassword: _m, ...u }) => u);
        case 'activate': {
          const t = target();
          t.status = 'active';
          t.disabledReason = null;
          addAudit(db, 'activate', me, t);
          return null;
        }
        case 'deactivate': {
          const t = target();
          t.status = 'disabled';
          t.disabledReason = 'admin';
          addAudit(db, 'deactivate', me, t);
          return null;
        }
        case 'delete_user': {
          // mesma cascata da exclusão pelo próprio usuário; fica só o evento no histórico
          const t = target();
          addAudit(db, 'account_delete', me, t);
          db.users = db.users.filter((u) => u.id !== t.id);
          db.messages = db.messages.filter((m) => m.senderId !== t.id);
          db.lists = Object.fromEntries(Object.entries(db.lists).filter(([owner]) => owner !== t.id));
          if (db.categories) db.categories = Object.fromEntries(Object.entries(db.categories).filter(([owner]) => owner !== t.id));
          db.failures = Object.fromEntries(Object.entries(db.failures).filter(([name]) => name !== t.username));
          return null;
        }
        case 'temp_password': {
          const t = target();
          const tempPassword = `Prov-${Math.random().toString(36).slice(2, 8)}-${Math.random().toString(36).slice(2, 8)}`;
          t.password = tempPassword;
          t.mustChangePassword = true;
          addAudit(db, 'temp_password', me, t);
          return { tempPassword };
        }
        case 'audit': {
          const limit = typeof field(body, 'limit') === 'number' ? (field(body, 'limit') as number) : 50;
          const before = field(body, 'before');
          const rows = before ? db.audit.filter((e) => Number(e.id) < Number(before)) : db.audit;
          return rows.slice(0, limit);
        }
        case 'messages':
          return db.messages.map(({ senderId: _s, ...m }) => m);
        case 'reply_message': {
          const msg = db.messages.find((m) => m.id === field(body, 'messageId'));
          const reply = String(field(body, 'reply') ?? '').trim();
          if (!msg) throw new MockError('invalid_input', 'Mensagem não encontrada.');
          if (!reply || reply.length > 2000) throw new MockError('invalid_input', 'Escreva uma resposta de até 2000 caracteres.');
          msg.reply = reply;
          msg.status = 'answered';
          msg.repliedAt = new Date().toISOString();
          return null;
        }
        default:
          throw new MockError('invalid_input', 'Ação desconhecida.');
      }
    }

    case 'contact': {
      if (action === 'my_messages') {
        const me = caller(db);
        return db.messages.filter((m) => m.senderId === me.id).map(({ senderId: _s, senderUsername: _u, ...m }) => m);
      }
      if (field(body, 'website')) return null; // honeypot
      const message = String(field(body, 'message') ?? '').trim();
      if (!message || message.length > 2000) throw new MockError('invalid_input', 'Escreva uma mensagem de até 2000 caracteres.');
      const nickname = String(field(body, 'nickname') ?? '').trim() || null;
      const sender = db.users.find((u) => u.id === getMockSessionUserId()) ?? null;
      db.messages.unshift({
        id: uuid(db), senderId: sender?.id ?? null, senderUsername: sender?.username ?? null, nickname, message,
        status: 'open', reply: null, repliedAt: null, createdAt: new Date().toISOString(),
      });
      return null;
    }

    default:
      throw new MockError('invalid_input', 'Pedido inválido.');
  }
}

const DEFAULT_MESSAGES: Partial<Record<ApiErrorCode, string>> = {
  invalid_credentials: 'Usuário ou senha incorretos.',
  locked: 'Muitas tentativas erradas. Aguarde 15 minutos e tente de novo.',
  pending_approval: 'Cadastro aguardando aprovação do administrador.',
  account_disabled: 'Conta desativada. Fale com o administrador.',
  forbidden: 'Você não tem permissão para fazer isso.',
  username_taken: 'Esse nome de usuário já está em uso. Escolha outro.',
  must_change_password: 'Troque sua senha provisória antes de continuar.',
};

export async function mockCall<T>(name: FunctionName, body: unknown): Promise<ApiResult<T>> {
  await new Promise((resolve) => setTimeout(resolve, 120));
  const db = loadDb();
  try {
    const data = handle(name, body, db);
    saveDb(db);
    return { ok: true, data: data as T };
  } catch (err) {
    saveDb(db);
    if (err instanceof MockError) {
      return { ok: false, error: { code: err.code, message: err.message || DEFAULT_MESSAGES[err.code] || 'Algo deu errado.' } };
    }
    return { ok: false, error: { code: 'internal', message: 'Algo deu errado. Tente de novo em instantes.' } };
  }
}

/* ===== Parte 2 — listas (mesmas regras da RPC apply_list_ops; ver lists/ops.ts) ===== */

/** "Baixar meus dados": as listas e, na Parte 3, mercados e preços pagos (sem a chave interna). */
function exportLists(s: ListsSnapshot) {
  const { pricePoints = [], ...rest } = s;
  return {
    ...rest,
    pricePoints: [...pricePoints]
      .sort((a, b) => b.boughtAt.localeCompare(a.boughtAt))
      .map(({ nameKey: _k, ...p }) => p),
  };
}

/** Leitura simulada: o que o select nas 4 tabelas devolveria (só as linhas do próprio usuário). */
export function mockListsFetch(): ApiResult<ListsSnapshot> {
  const db = loadDb();
  try {
    const me = caller(db);
    // O select nas tabelas não traz os preços pagos (o app usa price_summary/item_suggestions).
    const { pricePoints: _p, ...snapshot } = db.lists[me.id] ?? emptySnapshot();
    // Parte 4: o app lê só a marca e o apelido (não a sessão de quem alterou).
    const items = snapshot.items.map(({ shopperSessionId: _s, ...item }) => ({ ...item, unavailable: item.unavailable === true }));
    return { ok: true, data: structuredClone({ ...snapshot, items }) };
  } catch (err) {
    const code = err instanceof MockError ? err.code : 'internal';
    return { ok: false, error: { code, message: (err instanceof MockError && err.message) || 'Algo deu errado.' } };
  }
}

/** RPC simulada: o lote inteiro numa "transação" (tudo ou nada), sempre devolvendo o envelope. */
export function mockApplyListOps(ops: unknown): ApplyOpsResponse {
  const db = loadDb();
  let me: MockUser;
  try {
    me = caller(db);
  } catch {
    return { ok: false, error: { code: 'forbidden', message: 'Sua sessão expirou. Entre de novo.', opIndex: null } };
  }
  // Senha provisória: is_active_user() é falso e o banco recusa o lote inteiro (QA-36, 0008).
  if (me.mustChangePassword) {
    return { ok: false, error: { code: 'forbidden', message: 'Sua conta não pode alterar listas agora.', opIndex: null } };
  }
  const others = idsOfOthers(db, me.id);
  if (Array.isArray(ops) && ops.some((op) => typeof (op as { op?: unknown })?.op === 'string' && String((op as { op: string }).op).startsWith('share.'))) {
    return mockShareOwnerOp(db, me, ops, others);
  }
  try {
    const now = new Date().toISOString();
    const next = applyOps(db.lists[me.id] ?? emptySnapshot(), ops as never, {
      now,
      ownedByOther: (id) => others.has(id),
      rowBudget: MAX_ROWS_PER_BATCH, // QA-18
    });
    const before = db.lists[me.id] ?? emptySnapshot();
    categoriesOf(db, me.id); // semente com o estado de ANTES (como a migration)
    db.lists[me.id] = next;
    // 0019: o dono ensina a memória item → grupo nas próprias ops (o link compartilhado não passa aqui).
    learnCategories(db, me.id, before, next, ops as ListOp[], now);
    // D8: finalizar expira o link na hora; mandar a lista para a lixeira cancela.
    for (const op of ops as ListOp[]) {
      if (op.op === 'list.finalize') endShareLinks(db, op.id, 'expired', now);
      if (op.op === 'list.delete') endShareLinks(db, op.id, 'cancelled', now);
    }
    saveDb(db);
    return { ok: true, applied: Array.isArray(ops) ? ops.length : 0 };
  } catch (err) {
    if (err instanceof OpError) return { ok: false, error: { code: err.code, message: err.message, opIndex: err.opIndex } };
    return { ok: false, error: { code: 'internal', message: 'Não foi possível salvar agora. Tente de novo.', opIndex: null } };
  }
}

/* ===== Parte 3 — leituras de preços (mesmas regras de price_summary/item_suggestions) ===== */

function readRpc<T>(run: (s: ListsSnapshot) => T): ApiResult<T> {
  const db = loadDb();
  try {
    const me = db.users.find((u) => u.id === getMockSessionUserId());
    if (!me) throw new MockError('forbidden', 'Sua sessão expirou. Entre de novo.');
    // Igual ao banco (QA-36): conta não ativa ou com senha provisória lê [] (is_active_user, 0008);
    // o admin ativo lê os preços das próprias listas.
    if (me.status !== 'active' || me.mustChangePassword) return { ok: true, data: run(emptySnapshot()) };
    return { ok: true, data: run(db.lists[me.id] ?? emptySnapshot()) };
  } catch (err) {
    // ReadInputError = o HTTP 400 (22023) do banco; a tela trata como "sem dados".
    const message = err instanceof ReadInputError || err instanceof MockError ? err.message : 'Algo deu errado.';
    return { ok: false, error: { code: 'invalid_input', message } };
  }
}

export function mockPriceSummary(keys: unknown[] | null): ApiResult<PriceSummaryRow[]> {
  return readRpc((s) => priceSummaryFrom(s.pricePoints ?? [], s.markets ?? [], keys));
}

export function mockItemSuggestions(prefix: string): ApiResult<ItemSuggestion[]> {
  return readRpc((s) => suggestionsFrom(s.pricePoints ?? [], prefix));
}

/* ===== Grupos automáticos — memória item → grupo (mesmas regras da 0019) ===== */

const CATEGORY_MAX_ROWS = 2000;

/** A migration já aprende com os itens que estavam em sublistas (semente), uma vez por conta. */
function categoriesOf(db: MockDb, ownerId: string): Record<string, MockCategory> {
  db.categories ??= {};
  const existing = db.categories[ownerId];
  if (existing) return existing;
  const memory: Record<string, MockCategory> = {};
  const s = db.lists[ownerId] ?? emptySnapshot();
  const items = s.items.filter((i) => i.sectionId && !i.deletedAt).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  for (const item of items) {
    const key = itemKey(item.name);
    const section = s.sections.find((x) => x.id === item.sectionId && x.listId === item.listId);
    const group = section ? categoryName(section.name) : null;
    if (!key || !group) continue;
    const prev = memory[key];
    memory[key] = { group, subgroup: null, hits: (prev?.hits ?? 0) + 1, updatedAt: item.updatedAt };
  }
  db.categories[ownerId] = memory;
  return memory;
}

function learnCategories(db: MockDb, ownerId: string, before: ListsSnapshot, after: ListsSnapshot, ops: ListOp[], now: string): void {
  if (!Array.isArray(ops)) return;
  let memory = categoriesOf(db, ownerId);
  for (const [key, group] of learnFromOps(before, after, ops)) {
    const prev = memory[key];
    const inserted = !prev;
    memory[key] = {
      group,
      subgroup: prev && prev.group === group ? prev.subgroup : null,
      hits: (prev?.hits ?? 0) + 1,
      updatedAt: now,
    };
    const keys = Object.keys(memory);
    if (inserted && keys.length > CATEGORY_MAX_ROWS) {
      // saem as de menor hits e, no empate, as mais antigas; a recém-aprendida nunca sai
      const out = keys
        .filter((k) => k !== key)
        .sort((a, b) => (memory[a] as MockCategory).hits - (memory[b] as MockCategory).hits || (memory[a] as MockCategory).updatedAt.localeCompare((memory[b] as MockCategory).updatedAt))
        .slice(0, keys.length - CATEGORY_MAX_ROWS);
      const drop = new Set(out);
      memory = Object.fromEntries(Object.entries(memory).filter(([k]) => !drop.has(k)));
      (db.categories ??= {})[ownerId] = memory;
    }
  }
}

function categoryRows(db: MockDb, ownerId: string): CategoryRow[] {
  return Object.entries(categoriesOf(db, ownerId))
    .map(([itemKey, c]) => ({ itemKey, group: c.group, subgroup: c.subgroup, hits: c.hits, updatedAt: c.updatedAt }))
    .sort((a, b) => b.hits - a.hits || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, CATEGORY_MAX_ROWS);
}

/** item_categories(): conta sem acesso → erro (42501); o resto lê a própria memória. */
export function mockItemCategories(): ApiResult<CategoryRow[]> {
  const db = loadDb();
  const me = db.users.find((u) => u.id === getMockSessionUserId());
  if (!me || me.status !== 'active' || me.mustChangePassword) {
    return { ok: false, error: { code: 'forbidden', message: 'Conta sem acesso.' } };
  }
  const rows = categoryRows(db, me.id);
  saveDb(db); // guarda a semente
  return { ok: true, data: rows };
}

/* ===== Parte 4 — link compartilhado (mesmas regras da 0017 e da função `share`) ===== */

/** Ids de listas/itens/… de OUTRAS contas (o simulado recusa reusar). */
function idsOfOthers(db: MockDb, ownerId: string): Set<string> {
  return new Set(
    Object.entries(db.lists)
      .filter(([owner]) => owner !== ownerId)
      .flatMap(([, s]) => [...s.lists, ...s.sections, ...s.items, ...s.purchases, ...(s.markets ?? [])].map((r) => r.id)),
  );
}

const SHARE_EXPIRED_MESSAGE = 'Este link não vale mais.';
const SHARE_FORBIDDEN_MESSAGE = 'Pelo link só dá para incluir itens, alterar itens e mandar itens para a lixeira.';
const SHARE_LINKS_PER_DAY = 20;
const SHARE_MAX_SESSIONS = 5;
const NICKNAME_MAX = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 32 bytes aleatórios em base64url (43 caracteres), como o código e o token de verdade. */
function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Situação efetiva: ativo que passou da validade conta como expirado (como o share_status). */
function linkStatus(link: MockShareLink, now: number): MockShareLink['status'] {
  return link.status === 'active' && Date.parse(link.expiresAt) <= now ? 'expired' : link.status;
}

function endShareLinks(db: MockDb, listId: unknown, status: 'cancelled' | 'expired', now: string): number {
  let ended = 0;
  for (const link of db.shareLinks ?? []) {
    if (link.listId !== listId || link.status !== 'active') continue;
    link.status = status;
    if (status === 'cancelled') link.cancelledAt = now;
    else link.expiredAt = now;
    ended += 1;
  }
  return ended;
}

/** share.create / share.cancel do dono (só com internet, sozinhas no lote). */
function mockShareOwnerOp(db: MockDb, me: MockUser, ops: unknown[], others: Set<string>): ApplyOpsResponse {
  const fail = (code: 'invalid_input' | 'not_found' | 'forbidden' | 'limit_reached', message: string, opIndex: number | null = 0): ApplyOpsResponse => ({
    ok: false,
    error: { code, message, opIndex },
  });
  if (ops.length !== 1) return fail('invalid_input', 'Gere o link sozinho, sem outras alterações no mesmo envio.', ops.findIndex((o) => String((o as { op?: unknown })?.op).startsWith('share.')));
  const op = ops[0] as Record<string, unknown>;
  const now = new Date();
  const iso = now.toISOString();
  const snapshot = db.lists[me.id] ?? emptySnapshot();
  const listOk = (id: unknown) => typeof id === 'string' && snapshot.lists.some((l) => l.id === id && !l.deletedAt);
  if (op.op === 'share.cancel') {
    if (Object.keys(op).some((k) => k !== 'op' && k !== 'listId')) return fail('invalid_input', 'Campo desconhecido.');
    if (typeof op.listId !== 'string' || !UUID.test(op.listId)) return fail('invalid_input', 'Identificador inválido.');
    // Como o banco (share_close sob RLS): lista de outra conta → 0 linhas, ok, nada muda (QA-44).
    if (!snapshot.lists.some((l) => l.id === op.listId)) return { ok: true, applied: 0 };
    const ended = endShareLinks(db, op.listId, 'cancelled', iso);
    saveDb(db);
    return { ok: true, applied: ended };
  }
  if (op.op !== 'share.create') return fail('invalid_input', 'Operação desconhecida.');
  if (Object.keys(op).some((k) => !['op', 'id', 'listId'].includes(k))) return fail('invalid_input', 'Campo desconhecido.');
  if (typeof op.id !== 'string' || !UUID.test(op.id) || typeof op.listId !== 'string' || !UUID.test(op.listId)) {
    return fail('invalid_input', 'Identificador inválido.');
  }
  if (!listOk(op.listId)) return fail('not_found', 'Lista não encontrada.');
  const links = db.shareLinks ?? [];
  if (links.some((l) => l.id === op.id) || others.has(op.id)) return fail('forbidden', 'Esse identificador não é seu.');
  const today = links.filter((l) => l.ownerId === me.id && now.getTime() - Date.parse(l.createdAt) < 86_400_000).length;
  if (today >= SHARE_LINKS_PER_DAY) return fail('limit_reached', `Você já gerou ${SHARE_LINKS_PER_DAY} links hoje. Tente de novo amanhã.`);
  endShareLinks(db, op.listId, 'cancelled', iso); // D1: um link ativo por lista
  const code = randomToken();
  links.push({
    id: op.id,
    ownerId: me.id,
    listId: op.listId,
    code,
    status: 'active',
    expiresAt: new Date(now.getTime() + SHARE_DAYS * 86_400_000).toISOString(),
    createdAt: iso,
    cancelledAt: null,
    expiredAt: null,
  });
  db.shareLinks = links;
  saveDb(db);
  return { ok: true, applied: 1, shareCode: code };
}

/** share_status(list_id): o link mais recente da lista da conta, sem código nem hash. */
export function mockShareStatus(listId: string): ApiResult<ShareStatus | null> {
  const db = loadDb();
  let me: MockUser;
  try {
    me = caller(db);
  } catch (err) {
    const code = err instanceof MockError ? err.code : 'internal';
    return { ok: false, error: { code, message: 'Sua sessão expirou. Entre de novo.' } };
  }
  const now = Date.now();
  const link = (db.shareLinks ?? [])
    .filter((l) => l.ownerId === me.id && l.listId === listId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!link) return { ok: true, data: null };
  const status = linkStatus(link, now);
  const sessions = status === 'active' ? (db.shareSessions ?? []).filter((x) => x.linkId === link.id) : [];
  return {
    ok: true,
    data: {
      id: link.id,
      status,
      expiresAt: link.expiresAt,
      createdAt: link.createdAt,
      cancelledAt: link.cancelledAt,
      expiredAt: link.expiredAt,
      sessions: sessions.length,
      devices: sessions
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(({ nickname, createdAt, lastSeenAt }) => ({ nickname, createdAt, lastSeenAt })),
    },
  };
}

/** Resposta da função `share` simulada: envelope + o status HTTP que a função de verdade usaria. */
export interface MockShareResponse {
  status: number;
  body: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; opIndex?: number | null } };
}

const SHARE_HTTP: Record<string, number> = {
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  limit_reached: 409,
  share_full: 409,
  share_expired: 410,
  rate_limited: 429,
  internal: 500,
};

class ShareFail extends Error {
  constructor(
    public code: string,
    message: string,
    public opIndex: number | null = null,
  ) {
    super(message);
  }
}

/** Sessão → link → lista ativos, e o dono ativo; senão share_expired (sempre a mesma resposta). */
function liveSession(db: MockDb, token: unknown): { session: MockShareSession; link: MockShareLink; owner: MockUser } {
  const expired = () => new ShareFail('share_expired', SHARE_EXPIRED_MESSAGE);
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw expired();
  const session = (db.shareSessions ?? []).find((x) => x.token === token);
  const link = session && (db.shareLinks ?? []).find((l) => l.id === session.linkId);
  const owner = session && link && linkStatus(link, Date.now()) === 'active' ? liveOwner(db, link) : null;
  if (!session || !link || !owner) throw expired();
  return { session, link, owner };
}

function liveOwner(db: MockDb, link: MockShareLink): MockUser | null {
  const owner = db.users.find((u) => u.id === link.ownerId);
  const list = db.lists[link.ownerId]?.lists.find((l) => l.id === link.listId);
  return owner && owner.status === 'active' && list && !list.deletedAt ? owner : null;
}

function shareRead(db: MockDb, link: MockShareLink): ShareReadOutput {
  const s = db.lists[link.ownerId] ?? emptySnapshot();
  const list = s.lists.find((l) => l.id === link.listId);
  if (!list) throw new ShareFail('share_expired', SHARE_EXPIRED_MESSAGE);
  const market = list.marketId ? (s.markets ?? []).find((m) => m.id === list.marketId) : undefined;
  return {
    list: { id: list.id, name: list.name, limitCents: list.limitCents, marketName: market?.name ?? null },
    sections: s.sections
      .filter((x) => x.listId === list.id && !x.deletedAt)
      .sort((a, b) => a.position - b.position)
      .map(({ id, name, position }) => ({ id, name, position })),
    items: s.items
      .filter((i) => i.listId === list.id && isLiveItem(s, i))
      .sort((a, b) => a.position - b.position)
      .map(({ id, sectionId, name, quantity, unit, priceCents, checked, unavailable, position, updatedAt }) => ({
        id, sectionId, name, quantity, unit, priceCents, checked, unavailable: unavailable === true, position, updatedAt,
      })),
    expiresAt: link.expiresAt,
  };
}

/** D4: só item.create/update/set_unavailable/delete na lista do link; o resto → forbidden (op conhecida) ou invalid_input. */
const NICKNAME_STRIP = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u061c]/g;

function checkShopperOps(s: ListsSnapshot, listId: string, ops: unknown): void {
  if (!Array.isArray(ops) || ops.length < 1 || ops.length > 200) throw new ShareFail('invalid_input', 'Envie de 1 a 200 alterações por vez.');
  const known = new Set(['list.create', 'list.update', 'list.delete', 'list.restore', 'list.finalize', 'section.create', 'section.update', 'section.delete', 'section.restore', 'item.restore', 'market.create', 'market.update', 'market.delete', 'purchase.delete', 'trash.empty', 'share.create', 'share.cancel']);
  const created = new Set<string>();
  ops.forEach((raw, i) => {
    const op = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const kind = String(op.op);
    if (known.has(kind)) throw new ShareFail('forbidden', SHARE_FORBIDDEN_MESSAGE, i);
    if (kind === 'item.update' && 'position' in op) throw new ShareFail('invalid_input', 'Campo desconhecido: position.', i);
    // QA-44: sublista de outra lista (mesmo que da mesma dona) → not_found, como o banco.
    if ((kind === 'item.create' || kind === 'item.update') && typeof op.sectionId === 'string') {
      const section = s.sections.find((x) => x.id === op.sectionId);
      if (!section || section.listId !== listId) throw new ShareFail('not_found', 'Sublista não encontrada.', i);
    }
    if (kind === 'item.create') {
      if (op.listId !== listId) throw new ShareFail('not_found', 'Lista não encontrada.', i);
      const existing = s.items.find((x) => x.id === op.id);
      if (existing && existing.listId !== listId) throw new ShareFail('forbidden', 'Esse identificador não é seu.', i);
      if (typeof op.id === 'string') created.add(op.id);
    }
    if (kind === 'item.update' || kind === 'item.set_unavailable' || kind === 'item.delete') {
      const item = s.items.find((x) => x.id === op.id);
      const inList = item && item.listId === listId;
      // item.delete de um item já na lixeira (desta lista) = nada; o resto fora da lista → not_found.
      if (!created.has(String(op.id)) && (!inList || (kind !== 'item.delete' && !isLiveItem(s, item)))) {
        throw new ShareFail('not_found', 'Item não encontrado.', i);
      }
    }
  });
}

function shareAction(db: MockDb, body: unknown): unknown {
  const action = field(body, 'action');
  const now = new Date().toISOString();
  switch (action) {
    case 'open': {
      if (field(body, 'accept18') !== true || field(body, 'acceptTerms') !== true) {
        throw new ShareFail('invalid_input', 'Confirme que tem 18 anos ou mais e que aceita os Termos e a Política.');
      }
      const rawNick = field(body, 'nickname');
      if (rawNick !== undefined && rawNick !== null && typeof rawNick !== 'string') throw new ShareFail('invalid_input', 'Apelido inválido.');
      // Mesmo filtro do banco (share_open): invisíveis e marcas de direção saem (QA-39/QA-44).
      const nickname = typeof rawNick === 'string' ? cleanName(rawNick.replace(NICKNAME_STRIP, '')) || null : null;
      if (nickname && Array.from(nickname).length > NICKNAME_MAX) throw new ShareFail('invalid_input', `O apelido pode ter até ${NICKNAME_MAX} caracteres.`);
      const code = field(body, 'code');
      const link = typeof code === 'string' ? (db.shareLinks ?? []).find((l) => l.code === code) : undefined;
      if (!link || linkStatus(link, Date.now()) !== 'active' || !liveOwner(db, link)) throw new ShareFail('share_expired', SHARE_EXPIRED_MESSAGE);
      const sessions = db.shareSessions ?? [];
      if (sessions.filter((x) => x.linkId === link.id).length >= SHARE_MAX_SESSIONS) {
        throw new ShareFail('share_full', 'Este link já foi aberto em muitos aparelhos.');
      }
      const sessionToken = randomToken();
      sessions.push({ id: uuid(db), linkId: link.id, token: sessionToken, nickname, createdAt: now, lastSeenAt: now });
      db.shareSessions = sessions;
      return { sessionToken, expiresAt: link.expiresAt } satisfies ShareOpenOutput;
    }
    case 'read': {
      const { session, link } = liveSession(db, field(body, 'sessionToken'));
      session.lastSeenAt = now;
      return shareRead(db, link);
    }
    case 'ops': {
      const { session, link, owner } = liveSession(db, field(body, 'sessionToken'));
      const ops = field(body, 'ops');
      const snapshot = db.lists[owner.id] ?? emptySnapshot();
      checkShopperOps(snapshot, link.listId, ops);
      try {
        db.lists[owner.id] = applyOps(snapshot, ops as ListOp[], {
          now,
          ownedByOther: (id) => idsOfOthers(db, owner.id).has(id),
          rowBudget: MAX_ROWS_PER_BATCH,
          shopper: { sessionId: session.id, nickname: session.nickname },
        });
      } catch (err) {
        if (err instanceof OpError) throw new ShareFail(err.code, err.message, err.opIndex);
        throw err;
      }
      session.lastSeenAt = now;
      return { applied: (ops as unknown[]).length };
    }
    case 'leave': {
      const token = field(body, 'sessionToken');
      const gone = (db.shareSessions ?? []).find((x) => x.token === token);
      db.shareSessions = (db.shareSessions ?? []).filter((x) => x !== gone);
      if (gone) {
        // Itens que ela marcou ficam com a marca e o apelido, sem a sessão (on delete set null).
        for (const snapshot of Object.values(db.lists)) {
          for (const item of snapshot.items) if (item.shopperSessionId === gone.id) item.shopperSessionId = null;
        }
      }
      return null;
    }
    default:
      throw new ShareFail('invalid_input', 'Ação desconhecida.');
  }
}

/** Função `share` simulada (sem login): `open`, `read`, `ops` e `leave`. */
export async function mockShareCall(body: unknown): Promise<MockShareResponse> {
  await new Promise((resolve) => setTimeout(resolve, 60));
  const db = loadDb();
  try {
    const data = shareAction(db, body);
    saveDb(db);
    return { status: 200, body: { ok: true, data } };
  } catch (err) {
    if (err instanceof ShareFail) {
      saveDb(db); // nada do lote foi aplicado (applyOps não mexe no retrato recebido)
      const error = field(body, 'action') === 'ops' ? { code: err.code, message: err.message, opIndex: err.opIndex } : { code: err.code, message: err.message };
      return { status: SHARE_HTTP[err.code] ?? 400, body: { ok: false, error } };
    }
    return { status: 500, body: { ok: false, error: { code: 'internal', message: 'Algo deu errado. Tente de novo em instantes.' } } };
  }
}
