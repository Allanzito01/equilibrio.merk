import type { ApiErrorCode, ApiResult, AdminUser, LoginOutput } from './api-types';
import type { FunctionName } from './api';

/*
 * Respostas SIMULADAS para desenvolver as telas antes das Edge Functions existirem.
 * Só carregado quando VITE_API_MOCK=true fora de produção. Nada aqui é dado real.
 *
 * Usuários de exemplo (senha de todos: "senha-de-teste-123"):
 *   ana (ativa) · admin (admin) · pendente (aguardando) · desativado (desativada) · trocar (troca obrigatória)
 */

export const MOCK_PASSWORD = 'senha-de-teste-123';

const fail = <T>(code: ApiErrorCode, message: string): ApiResult<T> => ({ ok: false, error: { code, message } });
const ok = <T>(data: unknown): ApiResult<T> => ({ ok: true, data: data as T });

const users: AdminUser[] = [
  { id: 'u-ana', username: 'ana', role: 'user', status: 'active', disabledReason: null, createdAt: '2026-12-01T12:00:00Z', lastSeenAt: '2026-12-18T20:10:00Z' },
  { id: 'u-admin', username: 'admin', role: 'admin', status: 'active', disabledReason: null, createdAt: '2026-11-30T09:00:00Z', lastSeenAt: '2026-12-19T08:00:00Z' },
  { id: 'u-pendente', username: 'pendente', role: 'user', status: 'pending', disabledReason: null, createdAt: '2026-12-18T15:00:00Z', lastSeenAt: null },
  { id: 'u-desativado', username: 'desativado', role: 'user', status: 'disabled', disabledReason: 'inactivity', createdAt: '2026-08-01T10:00:00Z', lastSeenAt: '2026-09-01T10:00:00Z' },
  { id: 'u-trocar', username: 'trocar', role: 'user', status: 'active', disabledReason: null, createdAt: '2026-12-10T10:00:00Z', lastSeenAt: null },
];

function field(body: unknown, key: string): unknown {
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[key] : undefined;
}

function login(body: unknown): ApiResult<LoginOutput> {
  const username = String(field(body, 'username') ?? '').toLowerCase();
  const password = String(field(body, 'password') ?? '');
  const user = users.find((u) => u.username === username);
  if (!user || password !== MOCK_PASSWORD) return fail('invalid_credentials', 'Usuário ou senha incorretos.');
  if (user.status === 'pending') return fail('pending_approval', 'Cadastro aguardando aprovação.');
  if (user.status === 'disabled') return fail('account_disabled', 'Conta desativada. Fale com o administrador.');
  return ok({
    session: { access_token: 'mock-access', refresh_token: 'mock-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600 },
    profile: { username: user.username, role: user.role, status: user.status, mustChangePassword: user.username === 'trocar' },
  });
}

export async function mockCall<T>(name: FunctionName, body: unknown): Promise<ApiResult<T>> {
  await new Promise((resolve) => setTimeout(resolve, 150));
  const action = field(body, 'action');
  switch (name) {
    case 'login':
      return login(body) as ApiResult<T>;
    case 'register': {
      const username = String(field(body, 'username') ?? '').toLowerCase();
      if (users.some((u) => u.username === username)) return fail('username_taken', 'Esse nome de usuário já está em uso.');
      return ok({ status: 'pending' });
    }
    case 'account':
      if (action === 'export') return ok({ profile: { username: 'ana' }, exportedAt: new Date().toISOString() });
      return ok(null);
    case 'admin':
      if (action === 'list_users') return ok(users);
      if (action === 'temp_password') return ok({ tempPassword: 'Provisoria-Exemplo-7Q2x' });
      if (action === 'audit' || action === 'messages') return ok([]);
      return ok(null);
    case 'contact':
      return ok(action === 'my_messages' ? [] : null);
    default:
      return fail('invalid_input', 'Pedido inválido.');
  }
}
