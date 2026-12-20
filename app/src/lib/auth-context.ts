import { createContext, useContext } from 'react';
import type { ApiError, LoginInput, ProfileSummary } from './api-types';

export type AuthState =
  | { status: 'loading'; profile: null }
  | { status: 'signed_out'; profile: null; notice?: string }
  | { status: 'signed_in'; profile: ProfileSummary };

export type SignInResult = { ok: true; profile: ProfileSummary } | { ok: false; error: ApiError };

export interface AuthContextValue {
  state: AuthState;
  signIn(input: LoginInput): Promise<SignInResult>;
  /** "Sair" pedido pela pessoa: apaga também o cache e a fila das listas. */
  signOut(notice?: string): Promise<void>;
  /** A sessão acabou sozinha (ex.: 401 sem refresh): sai guardando as alterações pendentes. */
  expireSession(): Promise<void>;
  refreshProfile(): Promise<void>;
  /**
   * Reage a erros de sessão vindos da API em qualquer tela: conta desativada/pendente → sai;
   * troca de senha obrigatória → atualiza o perfil (a guarda leva para a troca).
   * Devolve true se o erro foi tratado aqui.
   */
  handleAuthError(error: ApiError): Promise<boolean>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth precisa estar dentro de <AuthProvider>.');
  return ctx;
}

/** Perfil do usuário logado (para telas que só existem logado). */
export function useProfile(): ProfileSummary {
  const { state } = useAuth();
  if (state.status !== 'signed_in') throw new Error('useProfile usado sem usuário logado.');
  return state.profile;
}
