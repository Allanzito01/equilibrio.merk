import { render } from '@testing-library/react';
import { App } from '../App';
import { AuthProvider } from '../components/AuthProvider';
import { COOKIE_NOTICE_KEY } from '../components/CookieNotice';
import { NOTICE_VERSION } from '../lib/legal';
import type { LoginOutput, ProfileSummary } from '../lib/api-types';
import type { AuthBackend } from '../lib/auth-backend';
import { interpretRpc, type FetchResult, type ListsBackend, type ReadResult, type SendResult } from '../lib/lists/backend';
import { ListsBackendContext } from '../lib/lists/context';
import type { ItemSuggestion, ListOp, ListsSnapshot, PriceSummaryRow } from '../lib/api-types';
import { applyOps, emptySnapshot, MAX_ROWS_PER_BATCH, type OpError } from '../lib/lists/ops';
import { priceSummaryFrom, ReadInputError, suggestionsFrom } from '../lib/lists/prices';
import { RouterProvider } from '../lib/router';

export const ANA: ProfileSummary = { username: 'ana', role: 'user', status: 'active', mustChangePassword: false };
export const ADMIN: ProfileSummary = { username: 'admin', role: 'admin', status: 'active', mustChangePassword: false };

/** Sessão falsa em memória para os testes de tela. */
export class FakeBackend implements AuthBackend {
  signOutCalls = 0;
  constructor(public profile: ProfileSummary | null = null) {}
  async restore() {
    return this.profile;
  }
  async refreshProfile() {
    return this.profile;
  }
  async establish(login: LoginOutput) {
    this.profile = login.profile;
  }
  async signOut() {
    this.signOutCalls += 1;
    this.profile = null;
  }
}

export function loginOk(profile: ProfileSummary): { ok: true; data: LoginOutput } {
  return { ok: true, data: { session: { access_token: 'a', refresh_token: 'r', expires_at: 0 }, profile } };
}

/** Servidor de listas em memória para os testes de tela (mesmas regras da RPC). */
export class FakeListsBackend implements ListsBackend {
  sent: ListOp[][] = [];
  offline = false;
  /** Parte 3: chamadas das leituras e falhas simuladas (HTTP 400/22023 = 'unavailable'). */
  summaryCalls: string[][] = [];
  suggestCalls: string[] = [];
  readsFail = false;
  constructor(public snapshot: ListsSnapshot = emptySnapshot()) {}
  async fetchAll(): Promise<FetchResult> {
    if (this.offline) return { kind: 'network' as const };
    const { pricePoints: _p, ...rest } = this.snapshot; // o select não traz os preços pagos
    return { kind: 'ok' as const, snapshot: structuredClone(rest) };
  }
  private read<T>(run: () => T): ReadResult<T> {
    if (this.offline) return { kind: 'network' };
    if (this.readsFail) return { kind: 'unavailable' };
    try {
      return { kind: 'ok', data: run() };
    } catch (e) {
      if (e instanceof ReadInputError) return { kind: 'unavailable' };
      throw e;
    }
  }
  async priceSummary(keys: string[]): Promise<ReadResult<PriceSummaryRow[]>> {
    this.summaryCalls.push(keys);
    return this.read(() => priceSummaryFrom(this.snapshot.pricePoints ?? [], this.snapshot.markets ?? [], keys));
  }
  async itemSuggestions(prefix: string): Promise<ReadResult<ItemSuggestion[]>> {
    this.suggestCalls.push(prefix);
    return this.read(() => suggestionsFrom(this.snapshot.pricePoints ?? [], prefix));
  }
  async send(ops: ListOp[]): Promise<SendResult> {
    if (this.offline) return { kind: 'network' as const };
    this.sent.push(ops);
    try {
      this.snapshot = applyOps(this.snapshot, ops, { now: new Date().toISOString(), rowBudget: MAX_ROWS_PER_BATCH });
      return { kind: 'ok' as const };
    } catch (e) {
      const err = e as OpError;
      // Mesmo caminho do servidor real: envelope ok:false interpretado pela regra do QA-17.
      return interpretRpc({ ok: false, error: { code: err.code, message: err.message, opIndex: err.opIndex } }, null, 200);
    }
  }
}

export function renderApp(
  path: string,
  options: { profile?: ProfileSummary | null; backend?: FakeBackend; showCookies?: boolean; lists?: FakeListsBackend } = {},
) {
  window.history.replaceState(null, '', path);
  if (!options.showCookies) localStorage.setItem(COOKIE_NOTICE_KEY, NOTICE_VERSION);
  const backend = options.backend ?? new FakeBackend(options.profile ?? null);
  const lists = options.lists ?? new FakeListsBackend();
  const utils = render(
    <RouterProvider>
      <ListsBackendContext.Provider value={lists}>
        <AuthProvider backend={backend}>
          <App />
        </AuthProvider>
      </ListsBackendContext.Provider>
    </RouterProvider>,
  );
  return { ...utils, backend, lists };
}
