import type { AuthState } from './auth-context';

/**
 * Quem pode abrir cada rota:
 *  - public: qualquer pessoa (legais, "Fale com o administrador", exemplo)
 *  - guest: só quem NÃO está logado (entrar, registrar, aguardando aprovação)
 *  - user: logado (e com senha já trocada, exceto a própria tela de troca)
 *  - admin: logado com papel admin (o servidor confere de novo a cada chamada)
 */
export type Access = 'public' | 'guest' | 'user' | 'admin';

export const PATHS = {
  home: '/',
  login: '/entrar',
  register: '/registrar',
  pending: '/aguardando',
  changePassword: '/trocar-senha',
  account: '/conta',
  admin: '/admin',
  contact: '/fale-conosco',
  terms: '/termos',
  privacy: '/politica',
  list: '/lista',
  trash: '/lixeira',
  history: '/historico',
  purchase: '/compra',
  markets: '/mercados',
} as const;

/** Endereço da tela de uma lista / de uma compra do histórico. */
export const listPath = (id: string) => `${PATHS.list}?id=${encodeURIComponent(id)}`;
export const purchasePath = (id: string) => `${PATHS.purchase}?id=${encodeURIComponent(id)}`;

/** Parte 3: comparar mercados de uma lista (caminho com o id, como no plano). */
export const comparePath = (id: string) => `/listas/${encodeURIComponent(id)}/comparar`;
export const COMPARE_PATTERN = /^\/listas\/([^/]+)\/comparar$/;

/** Id da lista em /listas/:id/comparar (null se o caminho não for esse ou o id for estranho). */
export function compareIdFrom(path: string): string | null {
  const match = COMPARE_PATTERN.exec(path);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

export type AccessDecision = { kind: 'loading' } | { kind: 'allow' } | { kind: 'redirect'; to: string };

export function decideAccess(access: Access, path: string, auth: AuthState): AccessDecision {
  if (access === 'public') return { kind: 'allow' };
  if (auth.status === 'loading') return { kind: 'loading' };
  const profile = auth.status === 'signed_in' ? auth.profile : null;

  if (access === 'guest') return profile ? { kind: 'redirect', to: PATHS.home } : { kind: 'allow' };

  if (!profile) return { kind: 'redirect', to: PATHS.login };
  if (profile.mustChangePassword && path !== PATHS.changePassword) return { kind: 'redirect', to: PATHS.changePassword };
  if (access === 'admin' && profile.role !== 'admin') return { kind: 'redirect', to: PATHS.home };
  return { kind: 'allow' };
}
