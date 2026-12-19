import { render } from '@testing-library/react';
import { App } from '../App';
import { AuthProvider } from '../components/AuthProvider';
import { COOKIE_NOTICE_KEY } from '../components/CookieNotice';
import type { LoginOutput, ProfileSummary } from '../lib/api-types';
import type { AuthBackend } from '../lib/auth-backend';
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

export function renderApp(path: string, options: { profile?: ProfileSummary | null; backend?: FakeBackend; showCookies?: boolean } = {}) {
  window.history.replaceState(null, '', path);
  if (!options.showCookies) localStorage.setItem(COOKIE_NOTICE_KEY, '1.0');
  const backend = options.backend ?? new FakeBackend(options.profile ?? null);
  const utils = render(
    <RouterProvider>
      <AuthProvider backend={backend}>
        <App />
      </AuthProvider>
    </RouterProvider>,
  );
  return { ...utils, backend };
}
