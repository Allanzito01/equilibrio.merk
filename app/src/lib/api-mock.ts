import type { ApiErrorCode, ApiResult, ApplyOpsResponse, ItemSuggestion, ListsSnapshot, PriceSummaryRow } from './api-types';
import type { FunctionName } from './api';
import {
  MOCK_PASSWORD,
  addAudit,
  getMockSessionUserId,
  loadDb,
  saveDb,
  setMockSessionUserId,
  uuid,
  type MockDb,
  type MockUser,
} from './mock-store';
import { applyOps, emptySnapshot, MAX_ROWS_PER_BATCH, OpError } from './lists/ops';
import { priceSummaryFrom, ReadInputError, suggestionsFrom } from './lists/prices';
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
        };
      }
      if (action === 'delete') {
        if (me.role === 'admin') throw new MockError('forbidden', 'A conta de administrador não pode ser excluída por aqui.');
        if (field(body, 'password') !== me.password) throw new MockError('invalid_credentials', 'A senha não confere.');
        addAudit(db, 'account_delete', me, me);
        db.users = db.users.filter((u) => u.id !== me.id);
        db.messages = db.messages.filter((m) => m.senderId !== me.id);
        db.lists = Object.fromEntries(Object.entries(db.lists).filter(([owner]) => owner !== me.id));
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
    return { ok: true, data: structuredClone(snapshot) };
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
  const others = new Set(
    Object.entries(db.lists)
      .filter(([owner]) => owner !== me.id)
      .flatMap(([, s]) => [...s.lists, ...s.sections, ...s.items, ...s.purchases, ...(s.markets ?? [])].map((r) => r.id)),
  );
  try {
    const next = applyOps(db.lists[me.id] ?? emptySnapshot(), ops as never, {
      now: new Date().toISOString(),
      ownedByOther: (id) => others.has(id),
      rowBudget: MAX_ROWS_PER_BATCH, // QA-18
    });
    db.lists[me.id] = next;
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
