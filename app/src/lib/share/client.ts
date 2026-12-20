import { isMockEnabled } from '../api';
import { readSupabaseConfig } from '../supabase';

/*
 * Cliente da Edge Function `share` (Parte 4). Quem recebe o link não tem conta: vai SÓ a chave
 * anônima (nunca o JWT de uma conta logada no mesmo navegador), sem cookies, sem cache e sem
 * Referer. O corpo leva o código (só no `open`) ou o sessionToken; nada disso vai para log.
 */

export type ShareCall<T> =
  | { kind: 'ok'; data: T }
  /** Sem conexão / tempo esgotado: nada foi feito. */
  | { kind: 'network' }
  /** Envelope de erro da função (opIndex só no `ops`). */
  | { kind: 'error'; status: number; code: string; message: string; opIndex: number | null }
  /** Resposta fora do envelope (ex.: 413 do gateway, HTML de erro). */
  | { kind: 'bad'; status: number };

const TIMEOUT_MS = 15_000;

function parse<T>(status: number, payload: unknown): ShareCall<T> {
  if (typeof payload !== 'object' || payload === null) return { kind: 'bad', status };
  const body = payload as Record<string, unknown>;
  if (body.ok === true && 'data' in body) return { kind: 'ok', data: body.data as T };
  const error = body.ok === false && typeof body.error === 'object' && body.error !== null ? (body.error as Record<string, unknown>) : null;
  if (error && typeof error.code === 'string' && typeof error.message === 'string') {
    const opIndex = typeof error.opIndex === 'number' && Number.isInteger(error.opIndex) && error.opIndex >= 0 ? error.opIndex : null;
    return { kind: 'error', status, code: error.code, message: error.message, opIndex };
  }
  return { kind: 'bad', status };
}

export async function callShare<T>(body: Record<string, unknown>): Promise<ShareCall<T>> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return { kind: 'network' };
  if (isMockEnabled()) {
    const { mockShareCall } = await import('../api-mock');
    const response = await mockShareCall(body);
    return parse<T>(response.status, response.body);
  }
  const config = readSupabaseConfig();
  if (!config) return { kind: 'bad', status: 0 };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(`${config.url}/functions/v1/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: config.anonKey, Authorization: `Bearer ${config.anonKey}` },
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
      return { kind: 'bad', status: response.status };
    }
    return parse<T>(response.status, payload);
  } catch {
    return { kind: 'network' };
  } finally {
    clearTimeout(timer);
  }
}
