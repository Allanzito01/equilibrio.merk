import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetInstallForTests } from '../lib/pwa/install';
import { InstallButton, IOS_INSTALL_HELP } from './InstallButton';

const realUa = navigator.userAgent;
function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => ua });
}
function setStandalone(value: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({ matches: value && query === '(display-mode: standalone)', media: query, addEventListener() {}, removeEventListener() {} }),
  });
}
/** Simula o beforeinstallprompt do Chrome/Edge. */
function firePrompt(outcome: 'accepted' | 'dismissed' = 'accepted') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
  const prompt = vi.fn(async () => undefined);
  event.prompt = prompt;
  event.userChoice = Promise.resolve({ outcome });
  act(() => {
    window.dispatchEvent(event);
  });
  return { event, prompt };
}

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

beforeEach(() => {
  resetInstallForTests();
  setStandalone(false);
  setUserAgent(ANDROID);
});
afterEach(() => {
  setUserAgent(realUa);
  Reflect.deleteProperty(window, 'matchMedia');
  Reflect.deleteProperty(navigator, 'standalone');
});

describe('InstallButton', () => {
  it('Android/Chrome/Edge: só aparece com o beforeinstallprompt; o clique chama prompt() e, aceito, o botão some', async () => {
    render(<InstallButton />);
    expect(screen.queryByRole('button', { name: 'Instalar app' })).not.toBeInTheDocument();
    const { event, prompt } = firePrompt('accepted');
    expect(event.defaultPrevented).toBe(true); // sem a barrinha automática
    await userEvent.click(screen.getByRole('button', { name: 'Instalar app' }));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Instalar app' })).not.toBeInTheDocument();
  });

  it('Android: recusado, o evento não serve mais (só um prompt por evento); com appinstalled o botão some', async () => {
    render(<InstallButton />);
    firePrompt('dismissed');
    await userEvent.click(screen.getByRole('button', { name: 'Instalar app' }));
    expect(screen.queryByRole('button', { name: 'Instalar app' })).not.toBeInTheDocument();
    firePrompt();
    expect(screen.getByRole('button', { name: 'Instalar app' })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('button', { name: 'Instalar app' })).not.toBeInTheDocument();
  });

  it('iPhone/iPad (sem beforeinstallprompt): o botão abre a ajuda curta, com aria-expanded', async () => {
    setUserAgent(IPHONE);
    render(<InstallButton />);
    const button = screen.getByRole('button', { name: 'Instalar app' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const help = screen.getByText(IOS_INSTALL_HELP);
    expect(help.textContent).toBe('Toque em Compartilhar ⬆️ e depois em Adicionar à Tela de Início.');
    expect(button).toHaveAttribute('aria-controls', help.id);
  });

  it('já instalado (display-mode standalone ou navigator.standalone): não mostra nada, nem com o evento', () => {
    setStandalone(true);
    const { container, unmount } = render(<InstallButton />);
    firePrompt();
    expect(container).toBeEmptyDOMElement();
    unmount();
    setStandalone(false);
    setUserAgent(IPHONE);
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    const other = render(<InstallButton />);
    expect(other.container).toBeEmptyDOMElement();
  });

  it('computador sem suporte (sem evento, sem iOS): nada', () => {
    setUserAgent('Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0');
    const { container } = render(<InstallButton />);
    expect(container).toBeEmptyDOMElement();
  });
});
