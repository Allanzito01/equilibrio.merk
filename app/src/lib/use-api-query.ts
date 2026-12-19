import { useCallback, useEffect, useState } from 'react';
import type { ApiResult } from './api-types';
import { friendlyError } from './errors';
import { useApiCall } from './use-api';

export interface ApiQuery<T> {
  data: T | null;
  error: string | null;
  /** Busca de novo (ex.: depois de uma ação). */
  reload: () => void;
}

/**
 * Carrega dados da API ao abrir a tela (e quando `reload` é chamado).
 * `request` deve ser estável (useCallback). Erros de sessão já são tratados por useApiCall.
 */
export function useApiQuery<T>(request: () => Promise<ApiResult<T>>): ApiQuery<T> {
  const call = useApiCall();
  const [key, setKey] = useState(0);
  const [state, setState] = useState<{ data: T | null; error: string | null }>({ data: null, error: null });

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await call(request);
      if (cancelled) return;
      setState((prev) => (result.ok ? { data: result.data, error: null } : { data: prev.data, error: friendlyError(result.error) }));
    })();
    return () => {
      cancelled = true;
    };
  }, [call, request, key]);

  const reload = useCallback(() => setKey((k) => k + 1), []);
  return { data: state.data, error: state.error, reload };
}
