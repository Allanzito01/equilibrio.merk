import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import type { ApiError, LoginInput, ProfileSummary } from '../lib/api-types';
import { AuthContext, type AuthContextValue, type AuthState, type SignInResult } from '../lib/auth-context';
import { clearActivity, defaultAuthBackend, isInactiveTooLong, touchActivity, type AuthBackend } from '../lib/auth-backend';
import { ERROR_TEXT } from '../lib/errors';
import { clearListsStorage } from '../lib/lists/store';

const INACTIVE_NOTICE = 'Por segurança, sua sessão terminou depois de muito tempo sem uso. Entre de novo.';
export const SESSION_ENDED_NOTICE = 'Sua sessão terminou. Entre de novo.';

export function AuthProvider({ children, backend }: { children: ReactNode; backend?: AuthBackend }) {
  const backendRef = useRef<AuthBackend>(backend ?? defaultAuthBackend());
  const [state, setState] = useState<AuthState>({ status: 'loading', profile: null });

  const signOut = useCallback(async (notice?: string) => {
    await backendRef.current.signOut();
    clearActivity();
    clearListsStorage(); // cache e fila das listas não ficam no aparelho depois de sair
    setState({ status: 'signed_out', profile: null, notice });
  }, []);

  /** Só contas ativas continuam logadas (o servidor também barra pelo RLS). */
  const accept = useCallback(
    async (profile: ProfileSummary | null) => {
      if (!profile) {
        setState({ status: 'signed_out', profile: null });
        return;
      }
      if (profile.status !== 'active') {
        await signOut(profile.status === 'pending' ? ERROR_TEXT.pending_approval : ERROR_TEXT.account_disabled);
        return;
      }
      touchActivity();
      setState({ status: 'signed_in', profile });
    },
    [signOut],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (isInactiveTooLong()) {
          if (!cancelled) await signOut(INACTIVE_NOTICE);
          return;
        }
        const profile = await backendRef.current.restore();
        if (!cancelled) await accept(profile);
      } catch {
        if (!cancelled) setState({ status: 'signed_out', profile: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accept, signOut]);

  const signIn = useCallback(
    async (input: LoginInput): Promise<SignInResult> => {
      const result = await api.login(input);
      if (!result.ok) return result;
      try {
        await backendRef.current.establish(result.data);
      } catch {
        return { ok: false, error: { code: 'internal', message: ERROR_TEXT.internal } };
      }
      await accept(result.data.profile);
      return { ok: true, profile: result.data.profile };
    },
    [accept],
  );

  const refreshProfile = useCallback(async () => {
    await accept(await backendRef.current.refreshProfile());
  }, [accept]);

  const handleAuthError = useCallback(
    async (error: ApiError) => {
      switch (error.code) {
        case 'account_disabled':
        case 'pending_approval':
          await signOut(ERROR_TEXT[error.code]);
          return true;
        case 'must_change_password':
          await refreshProfile();
          return true;
        case 'forbidden': {
          // "forbidden" também vem quando a sessão expirou: confere se ainda há sessão.
          const profile = await backendRef.current.refreshProfile();
          if (!profile) {
            await signOut(SESSION_ENDED_NOTICE);
            return true;
          }
          await accept(profile);
          return false;
        }
        default:
          return false;
      }
    },
    [accept, refreshProfile, signOut],
  );

  const value = useMemo<AuthContextValue>(
    () => ({ state, signIn, signOut, refreshProfile, handleAuthError }),
    [state, signIn, signOut, refreshProfile, handleAuthError],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
