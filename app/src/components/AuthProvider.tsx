import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import type { ApiError, LoginInput, ProfileSummary } from '../lib/api-types';
import { AuthContext, type AuthContextValue, type AuthState, type SignInResult } from '../lib/auth-context';
import { clearActivity, defaultAuthBackend, isInactiveTooLong, jwtSubject, touchActivity, type AuthBackend } from '../lib/auth-backend';
import { ERROR_TEXT } from '../lib/errors';
import { clearListsStorage, expireKeptQueue, pendingInStorage } from '../lib/lists/store';

const INACTIVE_NOTICE = 'Por segurança, sua sessão terminou depois de muito tempo sem uso. Entre de novo.';
export const SESSION_ENDED_NOTICE = 'Sua sessão terminou. Entre de novo.';

/** Acrescenta ao aviso da tela de entrada que há alterações das listas guardadas (QA-20). */
function withPendingNote(notice: string | undefined): string | undefined {
  const pending = pendingInStorage();
  if (!pending) return notice;
  const note =
    pending === 1
      ? '1 alteração das suas listas ainda não foi enviada: ela fica guardada neste aparelho (por até 30 dias) e vai quando você entrar de novo com a mesma conta. Se entrar com outra conta neste aparelho, ela será apagada.'
      : `${pending} alterações das suas listas ainda não foram enviadas: elas ficam guardadas neste aparelho (por até 30 dias) e vão quando você entrar de novo com a mesma conta. Se entrar com outra conta neste aparelho, elas serão apagadas.`;
  return notice ? `${notice} ${note}` : note;
}

export function AuthProvider({ children, backend }: { children: ReactNode; backend?: AuthBackend }) {
  const backendRef = useRef<AuthBackend>(backend ?? defaultAuthBackend());
  const [state, setState] = useState<AuthState>({ status: 'loading', profile: null });

  /** "Sair" pedido pela pessoa (já avisada das pendências): cache e fila das listas saem do aparelho. */
  const signOut = useCallback(async (notice?: string) => {
    await backendRef.current.signOut();
    clearActivity();
    clearListsStorage();
    setState({ status: 'signed_out', profile: null, notice });
  }, []);

  /**
   * Sessão que acabou sem o botão "Sair" (QA-20): apaga o cache das listas e só guarda a fila
   * se houver alterações não enviadas — elas vão quando o MESMO usuário entrar de novo.
   */
  const endSession = useCallback(async (notice?: string) => {
    await backendRef.current.signOut();
    clearActivity();
    clearListsStorage({ keepPending: true });
    setState({ status: 'signed_out', profile: null, notice: withPendingNote(notice) });
  }, []);

  /** Só contas ativas continuam logadas (o servidor também barra pelo RLS). */
  const accept = useCallback(
    async (profile: ProfileSummary | null) => {
      if (!profile) {
        clearListsStorage({ keepPending: true });
        setState({ status: 'signed_out', profile: null, notice: withPendingNote(undefined) });
        return;
      }
      if (profile.status !== 'active') {
        await endSession(profile.status === 'pending' ? ERROR_TEXT.pending_approval : ERROR_TEXT.account_disabled);
        return;
      }
      touchActivity();
      setState({ status: 'signed_in', profile });
    },
    [endSession],
  );

  useEffect(() => {
    let cancelled = false;
    expireKeptQueue(); // fila guardada há mais de 30 dias sai ao abrir o app (QA-25)
    (async () => {
      try {
        if (isInactiveTooLong()) {
          if (!cancelled) await endSession(INACTIVE_NOTICE);
          return;
        }
        const profile = await backendRef.current.restore();
        if (!cancelled) await accept(profile);
      } catch {
        if (cancelled) return;
        clearListsStorage({ keepPending: true });
        setState({ status: 'signed_out', profile: null, notice: withPendingNote(undefined) });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [accept, endSession]);

  const signIn = useCallback(
    async (input: LoginInput): Promise<SignInResult> => {
      const result = await api.login(input);
      if (!result.ok) return result;
      try {
        await backendRef.current.establish(result.data);
      } catch {
        return { ok: false, error: { code: 'internal', message: ERROR_TEXT.internal } };
      }
      // Dono dos dados das listas no aparelho = id da conta (QA-25): o `sub` do JWT ou, se o
      // token não for JWT (modo simulado), o perfil lido da sessão — o mesmo que o restore usa.
      const userId =
        result.data.profile.userId ??
        jwtSubject(result.data.session.access_token) ??
        (await backendRef.current.refreshProfile().catch(() => null))?.userId;
      const profile = userId ? { ...result.data.profile, userId } : result.data.profile;
      await accept(profile);
      return { ok: true, profile };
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
          await endSession(ERROR_TEXT[error.code]);
          return true;
        case 'must_change_password':
          await refreshProfile();
          return true;
        case 'forbidden': {
          // "forbidden" também vem quando a sessão expirou: confere se ainda há sessão.
          const profile = await backendRef.current.refreshProfile();
          if (!profile) {
            await endSession(SESSION_ENDED_NOTICE);
            return true;
          }
          await accept(profile);
          return false;
        }
        default:
          return false;
      }
    },
    [accept, refreshProfile, endSession],
  );

  const expireSession = useCallback(() => endSession(SESSION_ENDED_NOTICE), [endSession]);

  const value = useMemo<AuthContextValue>(
    () => ({ state, signIn, signOut, expireSession, refreshProfile, handleAuthError }),
    [state, signIn, signOut, expireSession, refreshProfile, handleAuthError],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
