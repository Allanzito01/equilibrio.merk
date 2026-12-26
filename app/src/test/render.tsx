import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { App } from '../App';
import { AuthProvider } from '../components/AuthProvider';
import { COOKIE_NOTICE_KEY } from '../components/CookieNotice';
import { NOTICE_VERSION } from '../lib/legal';
import type { LoginOutput, ProfileSummary } from '../lib/api-types';
import type { AuthBackend } from '../lib/auth-backend';
import { interpretRpc, type FetchResult, type ListsBackend, type ReadResult, type SendResult, type ShareOpResult } from '../lib/lists/backend';
import { ListsBackendContext } from '../lib/lists/context';
import type { ItemSuggestion, ListOp, ListsSnapshot, PriceSummaryRow, ShareOwnerOp, ShareStatus } from '../lib/api-types';
import { applyOps, emptySnapshot, MAX_ROWS_PER_BATCH, type OpError } from '../lib/lists/ops';
import { priceSummaryFrom, ReadInputError, suggestionsFrom } from '../lib/lists/prices';
import { learnFromOps, type CategoryRow } from '../lib/categories/group';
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
  /** Parte 4: o link da lista (um só, para os testes) e as ops de link enviadas. */
  share: ShareStatus | null = null;
  shareCalls: ShareOwnerOp[] = [];
  shareCodes = 0;
  constructor(public snapshot: ListsSnapshot = emptySnapshot()) {}
  async shareOp(op: ShareOwnerOp): Promise<ShareOpResult> {
    if (this.offline) return { kind: 'network' };
    this.shareCalls.push(op);
    const now = new Date().toISOString();
    if (op.op === 'share.cancel') {
      if (this.share?.status === 'active') this.share = { ...this.share, status: 'cancelled', cancelledAt: now, sessions: 0, devices: [] };
      return { kind: 'ok', shareCode: null };
    }
    if (!this.snapshot.lists.some((l) => l.id === op.listId && !l.deletedAt)) {
      return { kind: 'rejected', code: 'not_found', message: 'Lista não encontrada.', opIndex: 0 };
    }
    this.shareCodes += 1;
    this.share = { id: op.id, status: 'active', expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), createdAt: now, cancelledAt: null, expiredAt: null, sessions: 0, devices: [] };
    return { kind: 'ok', shareCode: `codigo-de-teste-${String(this.shareCodes).padStart(27, '0')}` };
  }
  async shareStatus(): Promise<ReadResult<ShareStatus | null>> {
    if (this.offline) return { kind: 'network' };
    return { kind: 'ok', data: this.share };
  }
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
  /** Grupos automáticos: memória item → grupo do servidor falso (aprende nas ops, como a 0019). */
  categories: CategoryRow[] = [];
  categoryCalls = 0;
  async itemCategories(): Promise<ReadResult<CategoryRow[]>> {
    this.categoryCalls += 1;
    return this.read(() => [...this.categories].sort((a, b) => b.hits - a.hits));
  }
  async send(ops: ListOp[]): Promise<SendResult> {
    if (this.offline) return { kind: 'network' as const };
    this.sent.push(ops);
    try {
      const before = this.snapshot;
      this.snapshot = applyOps(this.snapshot, ops, { now: new Date().toISOString(), rowBudget: MAX_ROWS_PER_BATCH });
      for (const [itemKey, group] of learnFromOps(before, this.snapshot, ops)) {
        const prev = this.categories.find((c) => c.itemKey === itemKey);
        const row = { itemKey, group, subgroup: null, hits: (prev?.hits ?? 0) + 1, updatedAt: new Date().toISOString() };
        this.categories = [...this.categories.filter((c) => c.itemKey !== itemKey), row];
      }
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
  options: {
    profile?: ProfileSummary | null;
    backend?: FakeBackend;
    showCookies?: boolean;
    lists?: FakeListsBackend;
    /** Envolve o <App /> (ex.: UpdateProvider, como no main.tsx). */
    wrap?: (app: ReactElement) => ReactElement;
  } = {},
) {
  window.history.replaceState(null, '', path);
  if (!options.showCookies) localStorage.setItem(COOKIE_NOTICE_KEY, NOTICE_VERSION);
  const backend = options.backend ?? new FakeBackend(options.profile ?? null);
  const lists = options.lists ?? new FakeListsBackend();
  const utils = render(
    <RouterProvider>
      <ListsBackendContext.Provider value={lists}>
        <AuthProvider backend={backend}>
          {options.wrap ? options.wrap(<App />) : <App />}
        </AuthProvider>
      </ListsBackendContext.Provider>
    </RouterProvider>,
  );
  return { ...utils, backend, lists };
}
