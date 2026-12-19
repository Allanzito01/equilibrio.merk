import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PATHS } from '../lib/access';
import { api } from '../lib/api';
import { CAPTCHA_MISSING, resetTurnstileLoader, TURNSTILE_SCRIPT, type TurnstileApi, type TurnstileOptions } from '../lib/captcha';
import { ANA, loginOk, renderApp } from '../test/render';

const KEY = 'chave-publica-de-teste';
const scripts = () => Array.from(document.querySelectorAll('script')).filter((s) => s.src.includes('challenges.cloudflare.com'));

function fakeTurnstile() {
  let options: TurnstileOptions | null = null;
  const api: TurnstileApi & { options: () => TurnstileOptions } = {
    render: vi.fn((_el: HTMLElement, opts: TurnstileOptions) => {
      options = opts;
      return 'widget-1';
    }),
    reset: vi.fn(),
    remove: vi.fn(),
    options: () => {
      if (!options) throw new Error('não renderizou');
      return options;
    },
  };
  return api;
}

afterEach(() => {
  vi.unstubAllEnvs();
  delete window.turnstile;
  resetTurnstileLoader();
  scripts().forEach((s) => s.remove());
});

async function fillLogin() {
  await userEvent.type(await screen.findByLabelText('Usuário'), 'ana');
  await userEvent.type(screen.getByLabelText('Senha'), 'senha-correta-1');
}

describe('captcha desligado (padrão: sem VITE_CAPTCHA_SITE_KEY)', () => {
  it('nada aparece, nenhum script da Cloudflare é carregado e o login não manda token', async () => {
    vi.stubEnv('VITE_CAPTCHA_SITE_KEY', '');
    const login = vi.spyOn(api, 'login').mockResolvedValue(loginOk(ANA));
    renderApp(PATHS.login);
    await fillLogin();
    expect(screen.queryByTestId('captcha')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(login).toHaveBeenCalledWith({ username: 'ana', password: 'senha-correta-1' });
    expect(scripts()).toHaveLength(0);
  });

  it('Registre-se também não mostra nada', async () => {
    renderApp(PATHS.register);
    await screen.findByRole('button', { name: 'Criar conta' });
    expect(screen.queryByTestId('captcha')).toBeNull();
    expect(scripts()).toHaveLength(0);
  });
});

describe('captcha ligado (com a chave)', () => {
  it('carrega o script oficial (arquivo externo) e desenha o widget em pt-BR', async () => {
    vi.stubEnv('VITE_CAPTCHA_SITE_KEY', KEY);
    renderApp(PATHS.login);
    await screen.findByTestId('captcha');
    await waitFor(() => expect(scripts()).toHaveLength(1));
    const script = scripts()[0] as HTMLScriptElement;
    expect(script.src).toBe(TURNSTILE_SCRIPT);
    expect(script.textContent).toBe('');
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    act(() => {
      script.dispatchEvent(new Event('load'));
    });
    await waitFor(() => expect(turnstile.render).toHaveBeenCalledTimes(1));
    expect(turnstile.options()).toMatchObject({ sitekey: KEY, language: 'pt-br', theme: 'auto' });
  });

  it('sem resolver a verificação, não envia; com o token, manda captchaToken e renova depois de um erro', async () => {
    vi.stubEnv('VITE_CAPTCHA_SITE_KEY', KEY);
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const login = vi.spyOn(api, 'login').mockResolvedValue({ ok: false, error: { code: 'invalid_credentials', message: '' } });
    renderApp(PATHS.login);
    await fillLogin();
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(screen.getByRole('alert')).toHaveTextContent(CAPTCHA_MISSING);
    expect(login).not.toHaveBeenCalled();

    await waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    act(() => turnstile.options().callback('token-1'));
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(login).toHaveBeenCalledWith({ username: 'ana', password: 'senha-correta-1', captchaToken: 'token-1' });
    await waitFor(() => expect(turnstile.reset).toHaveBeenCalledWith('widget-1'));

    // token usado foi descartado: precisa de um novo
    await userEvent.type(screen.getByLabelText('Senha'), 'outra-senha-12');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('cadastro manda captchaToken junto com o contrato', async () => {
    vi.stubEnv('VITE_CAPTCHA_SITE_KEY', KEY);
    const turnstile = fakeTurnstile();
    window.turnstile = turnstile;
    const register = vi.spyOn(api, 'register').mockResolvedValue({ ok: true, data: { status: 'pending' } });
    renderApp(PATHS.register);
    await userEvent.type(await screen.findByLabelText('Nome de usuário', { exact: false }), 'joao.silva');
    await userEvent.type(screen.getByLabelText('Senha'), 'uma-senha-boa');
    await userEvent.type(screen.getByLabelText('Repita a senha'), 'uma-senha-boa');
    for (const box of screen.getAllByRole('checkbox')) await userEvent.click(box);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    act(() => turnstile.options().callback('token-cadastro'));
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    expect(register).toHaveBeenCalledWith(expect.objectContaining({ username: 'joao.silva', captchaToken: 'token-cadastro', website: '' }));
  });

  it('falha ao carregar o script mostra aviso simples', async () => {
    vi.stubEnv('VITE_CAPTCHA_SITE_KEY', KEY);
    renderApp(PATHS.login);
    await waitFor(() => expect(scripts()).toHaveLength(1));
    act(() => {
      scripts()[0]?.dispatchEvent(new Event('error'));
    });
    expect(await screen.findByText(/Não foi possível carregar a verificação/)).toBeInTheDocument();
  });
});
