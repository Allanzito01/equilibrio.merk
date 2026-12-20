import { createContext, useContext } from 'react';

export interface RouterState {
  path: string;
  /** Parte "?a=b" do endereço atual ("" quando não há). */
  search: string;
  navigate: (to: string, options?: { replace?: boolean }) => void;
}

export const RouterContext = createContext<RouterState | null>(null);

/**
 * Aceita só caminhos internos ("/algo"). Recusa URLs absolutas, protocolo-relativas
 * ("//host"), barras invertidas e caracteres de controle — evita redirecionamento aberto.
 */
export function isSafeInternalPath(to: string): boolean {
  if (typeof to !== 'string' || !to.startsWith('/')) return false;
  if (to.startsWith('//')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(to)) return false;
  return true;
}

export function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.replace(/\/+$/, '') || '/';
  return pathname || '/';
}

export function useRouter(): RouterState {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter precisa estar dentro de <RouterProvider>.');
  return ctx;
}

/** Lê um parâmetro da query atual (ex.: "id" em /lista?id=…). */
export function useSearchParam(name: string): string | null {
  const { search } = useRouter();
  return new URLSearchParams(search).get(name);
}
