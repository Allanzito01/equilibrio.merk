import { useCallback } from 'react';
import type { ApiResult } from './api-types';
import { useAuth } from './auth-context';

/**
 * Executa uma chamada da API e, se o servidor disser que a conta foi desativada, está
 * pendente ou precisa trocar a senha, já reage (sair / ir para a troca). A tela recebe o
 * resultado normalmente para mostrar a mensagem.
 */
export function useApiCall() {
  const { handleAuthError } = useAuth();
  return useCallback(
    async <T,>(request: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> => {
      const result = await request();
      if (!result.ok) await handleAuthError(result.error);
      return result;
    },
    [handleAuthError],
  );
}
