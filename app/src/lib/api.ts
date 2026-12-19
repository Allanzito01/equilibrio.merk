import type {
  AdminMessage,
  AdminUser,
  ApiError,
  ApiResult,
  AuditEntry,
  ContactInput,
  ExportedData,
  MyMessage,
  LoginInput,
  LoginOutput,
  RegisterInput,
  RegisterOutput,
} from './api-types';
import { getSupabase, readSupabaseConfig } from './supabase';

/*
 * Cliente tipado das Edge Functions (POST JSON, resposta { ok, data } | { ok, error }).
 * Com VITE_API_MOCK=true (só em desenvolvimento/teste) responde com dados simulados.
 */

export type FunctionName = 'register' | 'login' | 'account' | 'admin' | 'contact';

const TIMEOUT_MS = 15_000;

export const NETWORK_ERROR: ApiError = {
  code: 'internal',
  message: 'Não foi possível conectar. Verifique sua internet e tente de novo.',
};
export const UNEXPECTED_ERROR: ApiError = {
  code: 'internal',
  message: 'Algo deu errado. Tente de novo em instantes.',
};

/**
 * O mock nunca vale no build de produção (modo "production"), mesmo com a variável ligada:
 * nesse modo o código simulado nem entra no pacote. Os testes E2E usam um build no modo "e2e".
 */
export function isMockEnabled(env: ImportMetaEnv = import.meta.env): boolean {
  return import.meta.env.MODE !== 'production' && env.VITE_API_MOCK === 'true';
}

/** Confere se a resposta segue o envelope do contrato; qualquer outra coisa vira erro genérico. */
export function parseEnvelope<T>(payload: unknown): ApiResult<T> {
  if (typeof payload !== 'object' || payload === null) return { ok: false, error: UNEXPECTED_ERROR };
  const body = payload as Record<string, unknown>;
  if (body.ok === true && 'data' in body) return { ok: true, data: body.data as T };
  if (body.ok === false && typeof body.error === 'object' && body.error !== null) {
    const error = body.error as Record<string, unknown>;
    if (typeof error.code === 'string' && typeof error.message === 'string') {
      return { ok: false, error: { code: error.code as ApiError['code'], message: error.message } };
    }
  }
  return { ok: false, error: UNEXPECTED_ERROR };
}

async function currentAccessToken(): Promise<string | null> {
  try {
    const { data } = await getSupabase().auth.getSession();
    return data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

async function callRemote<T>(name: FunctionName, body: unknown): Promise<ApiResult<T>> {
  const config = readSupabaseConfig();
  if (!config) return { ok: false, error: UNEXPECTED_ERROR };
  const token = (await currentAccessToken()) ?? config.anonKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${config.url}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: config.anonKey,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      return { ok: false, error: UNEXPECTED_ERROR };
    }
    return parseEnvelope<T>(payload);
  } catch {
    return { ok: false, error: NETWORK_ERROR };
  } finally {
    clearTimeout(timer);
  }
}

export async function callFunction<T>(name: FunctionName, body: unknown): Promise<ApiResult<T>> {
  if (isMockEnabled()) {
    const { mockCall } = await import('./api-mock');
    return mockCall<T>(name, body);
  }
  return callRemote<T>(name, body);
}

export const api = {
  register: (input: RegisterInput) => callFunction<RegisterOutput>('register', input),
  login: (input: LoginInput) => callFunction<LoginOutput>('login', input),

  account: {
    changePassword: (currentPassword: string, newPassword: string) =>
      callFunction<null>('account', { action: 'change_password', currentPassword, newPassword }),
    exportMyData: () => callFunction<ExportedData>('account', { action: 'export' }),
    deleteAccount: (password: string) => callFunction<null>('account', { action: 'delete', password }),
  },

  admin: {
    listUsers: () => callFunction<AdminUser[]>('admin', { action: 'list_users' }),
    activate: (userId: string) => callFunction<null>('admin', { action: 'activate', userId }),
    deactivate: (userId: string) => callFunction<null>('admin', { action: 'deactivate', userId }),
    /** Exclui de vez uma conta que não é de admin (recusar cadastro ou excluir conta). */
    deleteUser: (userId: string) => callFunction<null>('admin', { action: 'delete_user', userId }),
    tempPassword: (userId: string) =>
      callFunction<{ tempPassword: string }>('admin', { action: 'temp_password', userId }),
    audit: (params: { limit?: number; before?: string } = {}) =>
      callFunction<AuditEntry[]>('admin', { action: 'audit', ...params }),
    messages: () => callFunction<AdminMessage[]>('admin', { action: 'messages' }),
    replyMessage: (messageId: string, reply: string) =>
      callFunction<null>('admin', { action: 'reply_message', messageId, reply }),
  },

  contact: {
    send: (input: ContactInput) => callFunction<null>('contact', input),
    myMessages: () => callFunction<MyMessage[]>('contact', { action: 'my_messages' }),
  },
} as const;
