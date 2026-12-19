import { useEffect } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth-context';
import { INACTIVITY_LIMIT_MS } from '../lib/auth-backend';
import { ANA, FakeBackend, loginOk } from '../test/render';
import { AuthProvider } from './AuthProvider';

const holder: { ctx: ReturnType<typeof useAuth> | null } = { ctx: null };
function ctx() {
  if (!holder.ctx) throw new Error('Probe não montado');
  return holder.ctx;
}
function Probe() {
  const value = useAuth();
  useEffect(() => {
    holder.ctx = value;
  });
  const s = value.state;
  return <p data-testid="state">{s.status === 'signed_out' ? `out:${s.notice ?? ''}` : s.status === 'signed_in' ? `in:${s.profile.username}` : 'loading'}</p>;
}
const mount = (backend: FakeBackend) =>
  render(
    <AuthProvider backend={backend}>
      <Probe />
    </AuthProvider>,
  );

describe('AuthProvider', () => {
  it('restaura sessão de conta ativa', async () => {
    mount(new FakeBackend(ANA));
    expect(await screen.findByText('in:ana')).toBeInTheDocument();
  });

  it('conta pendente/desativada é desconectada com aviso', async () => {
    const backend = new FakeBackend({ ...ANA, status: 'pending' });
    mount(backend);
    expect(await screen.findByText(/^out:.*aguardando a aprovação/)).toBeInTheDocument();
    expect(backend.signOutCalls).toBe(1);
  });

  it('sessão parada há mais de 30 dias termina', async () => {
    localStorage.setItem('equilibrio-merk-last-active', String(Date.now() - INACTIVITY_LIMIT_MS - 1000));
    const backend = new FakeBackend(ANA);
    mount(backend);
    expect(await screen.findByText(/^out:Por segurança/)).toBeInTheDocument();
    expect(backend.signOutCalls).toBe(1);
  });

  it('signIn guarda a sessão recebida do login', async () => {
    const backend = new FakeBackend(null);
    const login = vi.spyOn(api, 'login').mockResolvedValue(loginOk(ANA));
    mount(backend);
    await screen.findByText('out:');
    await act(async () => {
      await ctx().signIn({ username: 'ana', password: 'x'.repeat(10) });
    });
    expect(login).toHaveBeenCalledWith({ username: 'ana', password: 'x'.repeat(10) });
    expect(backend.profile).toEqual(ANA);
    expect(screen.getByTestId('state')).toHaveTextContent('in:ana');
  });

  it('erro de conta desativada vindo de qualquer tela desconecta', async () => {
    const backend = new FakeBackend(ANA);
    mount(backend);
    await screen.findByText('in:ana');
    let handled = false;
    await act(async () => {
      handled = await ctx().handleAuthError({ code: 'account_disabled', message: '' });
    });
    expect(handled).toBe(true);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('out:Sua conta está desativada'));
  });

  it('erro de troca obrigatória relê o perfil', async () => {
    const backend = new FakeBackend(ANA);
    mount(backend);
    await screen.findByText('in:ana');
    backend.profile = { ...ANA, mustChangePassword: true };
    await act(async () => {
      await ctx().handleAuthError({ code: 'must_change_password', message: '' });
    });
    const state = ctx().state;
    expect(state.status === 'signed_in' && state.profile.mustChangePassword).toBe(true);
  });

  it('"forbidden" com a sessão expirada desconecta; com sessão válida, não', async () => {
    const backend = new FakeBackend(ANA);
    mount(backend);
    await screen.findByText('in:ana');
    let handled = true;
    await act(async () => {
      handled = await ctx().handleAuthError({ code: 'forbidden', message: 'Você não tem permissão para fazer isso.' });
    });
    expect(handled).toBe(false);
    expect(screen.getByTestId('state')).toHaveTextContent('in:ana');

    backend.profile = null; // sessão expirou no servidor
    await act(async () => {
      handled = await ctx().handleAuthError({ code: 'forbidden', message: 'Sua sessão expirou. Entre de novo.' });
    });
    expect(handled).toBe(true);
    expect(screen.getByTestId('state')).toHaveTextContent('out:Sua sessão terminou. Entre de novo.');
  });
});
