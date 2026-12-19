import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PATHS } from './lib/access';
import { APP_VERSION } from './lib/version';
import { ROUTES } from './routes';
import { ADMIN, ANA, renderApp } from './test/render';
import { rootVersion } from './test/paths';

describe('versão do sistema', () => {
  it('a versão injetada no build é a do package.json da raiz', () => {
    expect(APP_VERSION).toBe(rootVersion);
  });

  it.each(Object.keys(ROUTES).concat('/rota-inexistente'))('rodapé de %s mostra "V <versão da raiz>"', async (path) => {
    renderApp(path, { profile: ADMIN });
    expect(await screen.findByRole('contentinfo')).toHaveTextContent(`V ${rootVersion}`);
  });
});

describe('guardas de rota', () => {
  it('sem login, telas internas levam para a entrada', async () => {
    for (const path of [PATHS.home, PATHS.account, PATHS.admin, PATHS.changePassword]) {
      const { unmount } = renderApp(path);
      expect(await screen.findByRole('button', { name: 'Entrar' })).toBeInTheDocument();
      expect(window.location.pathname).toBe(PATHS.login);
      unmount();
    }
  });

  it('logado, a tela de entrada leva para o início', async () => {
    renderApp(PATHS.login, { profile: ANA });
    expect(await screen.findByRole('heading', { name: 'Olá, ana!' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.home);
  });

  it('senha provisória obriga a troca antes de qualquer outra tela interna', async () => {
    renderApp(PATHS.account, { profile: { ...ANA, mustChangePassword: true } });
    expect(await screen.findByRole('heading', { name: 'Criar senha nova' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.changePassword);
  });

  it('painel do admin só para administrador', async () => {
    renderApp(PATHS.admin, { profile: ANA });
    expect(await screen.findByRole('heading', { name: 'Olá, ana!' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.home);
  });

  it('páginas públicas abrem sem login', async () => {
    for (const path of [PATHS.contact, PATHS.terms, PATHS.privacy, '/exemplo']) {
      const { unmount } = renderApp(path);
      expect(window.location.pathname).toBe(path);
      expect(await screen.findByRole('contentinfo')).toBeInTheDocument();
      unmount();
    }
  });

  it('conta não ativa é desconectada ao abrir o app', async () => {
    const { backend } = renderApp(PATHS.home, { profile: { ...ANA, status: 'disabled' } });
    expect(await screen.findByText('Sua conta está desativada. Fale com o administrador.')).toBeInTheDocument();
    expect(backend.signOutCalls).toBe(1);
  });

  it('rota desconhecida mostra a página 404', async () => {
    renderApp('/nao-existe');
    expect(await screen.findByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
  });

  it('título da aba acompanha a tela', async () => {
    renderApp(PATHS.terms);
    await screen.findByRole('heading', { name: 'Termos de Uso', level: 1 });
    expect(document.title).toBe('Termos de Uso — equilibrio.merk');
  });
});

describe('/exemplo (tela aprovada pelo dono)', () => {
  it('mostra o login e a lista fictícia com o total', async () => {
    renderApp('/exemplo');
    expect(await screen.findByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Limpeza' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Total da compra' })).toHaveTextContent('82% do limite — perto do limite');
  });
});
