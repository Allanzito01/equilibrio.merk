import { describe, expect, it } from 'vitest';
import { decideAccess, PATHS } from './access';
import type { AuthState } from './auth-context';

const out: AuthState = { status: 'signed_out', profile: null };
const loading: AuthState = { status: 'loading', profile: null };
const user: AuthState = { status: 'signed_in', profile: { username: 'ana', role: 'user', status: 'active', mustChangePassword: false } };
const admin: AuthState = { status: 'signed_in', profile: { username: 'adm', role: 'admin', status: 'active', mustChangePassword: false } };
const mustChange: AuthState = { status: 'signed_in', profile: { username: 'ana', role: 'user', status: 'active', mustChangePassword: true } };

describe('decideAccess', () => {
  it('público sempre abre (mesmo carregando)', () => {
    for (const s of [out, loading, user, mustChange]) expect(decideAccess('public', PATHS.terms, s)).toEqual({ kind: 'allow' });
  });
  it('espera a sessão carregar nas telas protegidas', () => {
    expect(decideAccess('user', PATHS.home, loading)).toEqual({ kind: 'loading' });
  });
  it('não logado → entrar', () => {
    expect(decideAccess('user', PATHS.account, out)).toEqual({ kind: 'redirect', to: PATHS.login });
    expect(decideAccess('admin', PATHS.admin, out)).toEqual({ kind: 'redirect', to: PATHS.login });
  });
  it('logado não vê telas de visitante', () => {
    expect(decideAccess('guest', PATHS.login, user)).toEqual({ kind: 'redirect', to: PATHS.home });
    expect(decideAccess('guest', PATHS.register, out)).toEqual({ kind: 'allow' });
  });
  it('troca de senha obrigatória antes de tudo', () => {
    expect(decideAccess('user', PATHS.home, mustChange)).toEqual({ kind: 'redirect', to: PATHS.changePassword });
    expect(decideAccess('user', PATHS.changePassword, mustChange)).toEqual({ kind: 'allow' });
    expect(decideAccess('admin', PATHS.admin, { ...admin, profile: { ...admin.profile, mustChangePassword: true } })).toEqual({
      kind: 'redirect',
      to: PATHS.changePassword,
    });
  });
  it('admin só para papel admin', () => {
    expect(decideAccess('admin', PATHS.admin, user)).toEqual({ kind: 'redirect', to: PATHS.home });
    expect(decideAccess('admin', PATHS.admin, admin)).toEqual({ kind: 'allow' });
  });
});
