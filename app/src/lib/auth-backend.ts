import type { LoginOutput, ProfileSummary } from './api-types';
import { isMockEnabled } from './api';
import { getSupabase } from './supabase';

/*
 * Onde a sessão mora. Duas implementações:
 *  - supabase: setSession com os tokens devolvidos pela função "login"; perfil lido de
 *    "profiles" (o RLS só deixa ler o próprio).
 *  - mock: localStorage, para o modo simulado (desenvolvimento/E2E).
 * Os testes de componentes injetam uma implementação falsa.
 */

export interface AuthBackend {
  /** Sessão salva no aparelho → perfil atual (ou null se não houver/expirou). */
  restore(): Promise<ProfileSummary | null>;
  /** Guarda a sessão recebida do login. */
  establish(login: LoginOutput): Promise<void>;
  /** Relê o perfil no servidor (status/troca de senha podem ter mudado). */
  refreshProfile(): Promise<ProfileSummary | null>;
  signOut(): Promise<void>;
}

/** Sessão expira por inatividade no aparelho (o servidor também limita a sessão). */
export const INACTIVITY_LIMIT_MS = 30 * 24 * 60 * 60 * 1000;
const LAST_ACTIVE_KEY = 'equilibrio-merk-last-active';

export function touchActivity(now: number = Date.now()): void {
  try {
    localStorage.setItem(LAST_ACTIVE_KEY, String(now));
  } catch {
    /* armazenamento indisponível: sem marcação */
  }
}

export function isInactiveTooLong(now: number = Date.now()): boolean {
  const raw = localStorage.getItem(LAST_ACTIVE_KEY);
  if (!raw) return false;
  const last = Number(raw);
  return Number.isFinite(last) && now - last > INACTIVITY_LIMIT_MS;
}

export function clearActivity(): void {
  localStorage.removeItem(LAST_ACTIVE_KEY);
}

interface ProfileRow {
  username: string;
  role: ProfileSummary['role'];
  status: ProfileSummary['status'];
  must_change_password: boolean;
}

async function readOwnProfile(): Promise<ProfileSummary | null> {
  const supabase = getSupabase();
  const { data: sessionData } = await supabase.auth.getSession();
  const userId = sessionData.session?.user.id;
  if (!userId) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select('username, role, status, must_change_password')
    .eq('id', userId)
    .maybeSingle<ProfileRow>();
  if (error || !data) return null;
  return { userId, username: data.username, role: data.role, status: data.status, mustChangePassword: data.must_change_password };
}

/** `sub` (id da conta) de um JWT, sem validar (só para identificar o dono dos dados no aparelho). */
export function jwtSubject(token: string): string | undefined {
  try {
    const payload = token.split('.')[1];
    if (!payload) return undefined;
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: unknown };
    return typeof json.sub === 'string' && json.sub ? json.sub : undefined;
  } catch {
    return undefined;
  }
}

export const supabaseAuthBackend: AuthBackend = {
  restore: readOwnProfile,
  refreshProfile: readOwnProfile,
  async establish(login) {
    const { error } = await getSupabase().auth.setSession({
      access_token: login.session.access_token,
      refresh_token: login.session.refresh_token,
    });
    if (error) throw new Error('Não foi possível iniciar a sessão.');
  },
  async signOut() {
    try {
      await getSupabase().auth.signOut({ scope: 'local' });
    } catch {
      /* mesmo sem rede, a sessão local é apagada pelo cliente */
    }
  },
};

async function mockProfile(): Promise<ProfileSummary | null> {
  const { getMockSessionUserId, loadDb } = await import('./mock-store');
  const id = getMockSessionUserId();
  const user = loadDb().users.find((u) => u.id === id);
  return user ? { userId: user.id, username: user.username, role: user.role, status: user.status, mustChangePassword: user.mustChangePassword } : null;
}

export const mockAuthBackend: AuthBackend = {
  restore: mockProfile,
  refreshProfile: mockProfile,
  async establish() {
    /* a função "login" simulada já gravou a sessão */
  },
  async signOut() {
    const { setMockSessionUserId } = await import('./mock-store');
    setMockSessionUserId(null);
  },
};

export function defaultAuthBackend(): AuthBackend {
  return isMockEnabled() ? mockAuthBackend : supabaseAuthBackend;
}
