import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { RegisterSWOptions } from 'vite-plugin-pwa/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PATHS } from '../lib/access';
import { QUEUE_KEY } from '../lib/lists/store';
import { registerPendingSender } from '../lib/pwa/pending';
import { CHECK_INTERVAL_MS } from '../lib/pwa/update';
import { APP_VERSION } from '../lib/version';
import { ANA, renderApp } from '../test/render';
import { UpdateProvider } from './UpdateProvider';
import { UpdateTools } from './UpdateTools';

/* ---------- vite-plugin-pwa falso (virtual:pwa-register/react) ---------- */
const sw = vi.hoisted(() => ({
  needRefresh: false,
  options: null as RegisterSWOptions | null,
  updateServiceWorker: (() => Promise.resolve()) as (reload?: boolean) => Promise<void>,
}));

vi.mock('virtual:pwa-register/react', async () => {
  const { useEffect, useState } = await import('react');
  return {
    useRegisterSW(options: RegisterSWOptions) {
      const [needRefresh, setNeedRefresh] = useState(sw.needRefresh);
      const [offlineReady, setOfflineReady] = useState(false);
      useEffect(() => {
        sw.options = options;
        options.onRegisteredSW?.('/sw.js', registration as unknown as ServiceWorkerRegistration);
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return { needRefresh: [needRefresh, setNeedRefresh], offlineReady: [offlineReady, setOfflineReady], updateServiceWorker: (r?: boolean) => sw.updateServiceWorker(r) };
    },
  };
});

/* ---------- service worker, Cache Storage e /version.json falsos ---------- */
const container = new EventTarget() as EventTarget & { getRegistration: () => Promise<unknown>; getRegistrations: () => Promise<unknown[]> };
const waiting = { postMessage: vi.fn() };
const registration = {
  waiting: null as typeof waiting | null,
  installing: null,
  update: vi.fn(async () => undefined),
  unregister: vi.fn(async () => true),
};
container.getRegistration = async () => registration;
container.getRegistrations = async () => [registration];

let published = APP_VERSION;
const fetchMock = vi.fn(async () => new Response(JSON.stringify({ version: published })));
const cacheNames = new Set<string>();
const cachesMock = {
  keys: vi.fn(async () => [...cacheNames]),
  delete: vi.fn(async (name: string) => cacheNames.delete(name)),
};

const NEWER = '99.0.0';
const reload = vi.fn();

beforeEach(() => {
  sw.needRefresh = false;
  sw.updateServiceWorker = vi.fn(async () => {
    container.dispatchEvent(new Event('controllerchange')); // o SW novo assume a página
  });
  registration.waiting = null;
  published = APP_VERSION;
  ['workbox-precache-v2-https://app/', 'workbox-runtime-https://app/', 'equilibrio-merk-data-v1', 'cache-velho'].forEach((n) => cacheNames.add(n));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('caches', cachesMock);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  cacheNames.clear();
  fetchMock.mockClear();
  reload.mockReset();
  registration.update.mockClear();
  registration.unregister.mockClear();
  waiting.postMessage.mockClear();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

function renderProvider(children: React.ReactNode = <UpdateTools variant="card" />) {
  return render(
    <div id="root">
      <UpdateProvider reload={reload}>{children}</UpdateProvider>
    </div>,
  );
}

describe('aviso "Nova versão disponível"', () => {
  it('abre com needRefresh, mostra a versão do version.json e trava o resto da tela', async () => {
    sw.needRefresh = true;
    registration.waiting = waiting;
    published = NEWER;
    renderProvider();
    const dialog = await screen.findByRole('alertdialog', { name: 'Nova versão disponível' });
    await waitFor(() =>
      expect(dialog).toHaveAccessibleDescription(`O equilibrio.merk foi atualizado para a versão ${NEWER}. Toque em OK para carregar as novidades.`),
    );
    expect(screen.getByRole('button', { name: 'OK, atualizar' })).toHaveFocus();
    expect(document.getElementById('root')).toHaveAttribute('inert');
  });

  it('OK: atualiza o SW, limpa os caches (menos precache e dados) e recarrega; localStorage intacto', async () => {
    sw.needRefresh = true;
    registration.waiting = waiting;
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ data: [] }));
    localStorage.setItem('sb-sessao', 'token');
    const before = { ...localStorage };
    renderProvider();
    await userEvent.click(await screen.findByRole('button', { name: 'OK, atualizar' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sw.updateServiceWorker).toHaveBeenCalledWith(true);
    expect([...cacheNames]).toEqual(['workbox-precache-v2-https://app/', 'equilibrio-merk-data-v1']);
    expect(registration.unregister).not.toHaveBeenCalled();
    expect({ ...localStorage }).toEqual(before);
  });

  it('fila pendente segura o reload ("Enviando suas alterações…")', async () => {
    sw.needRefresh = true;
    registration.waiting = waiting;
    let release!: () => void;
    const sender = {
      pendingCount: 2,
      sendPendingNow: vi.fn(
        () =>
          new Promise<number>((resolve) => {
            release = () => {
              sender.pendingCount = 0;
              resolve(0);
            };
          }),
      ),
    };
    const off = registerPendingSender(sender);
    renderProvider();
    await userEvent.click(await screen.findByRole('button', { name: 'OK, atualizar' }));
    expect(await screen.findByText('Enviando suas alterações… (2 alterações)')).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(sw.updateServiceWorker).not.toHaveBeenCalled();
    act(() => release());
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    off();
  });

  it('"Depois" fecha o aviso; ele volta depois de 30 minutos', async () => {
    vi.useFakeTimers();
    sw.needRefresh = true;
    registration.waiting = waiting;
    renderProvider(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Depois' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(document.getElementById('root')).not.toHaveAttribute('inert');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS - 1000);
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByRole('alertdialog', { name: 'Nova versão disponível' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it('Esc também é "Depois"', async () => {
    sw.needRefresh = true;
    renderProvider(null);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('rede de segurança: version.json mais novo que o JS abre o aviso mesmo sem SW novo; OK faz o Ctrl+F5', async () => {
    published = NEWER;
    renderProvider(null);
    expect(await screen.findByRole('alertdialog', { name: 'Nova versão disponível' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'OK, atualizar' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(sw.updateServiceWorker).not.toHaveBeenCalled();
    expect([...cacheNames]).toEqual(['equilibrio-merk-data-v1']);
    expect(registration.unregister).toHaveBeenCalled();
  });
});

describe('detecção com o app aberto há horas', () => {
  it('checa ao abrir, a cada 30 min, ao voltar a ficar visível (pageshow também) e ao reconectar', async () => {
    vi.useFakeTimers();
    renderProvider(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(registration.update).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow')); // chega junto: não checa duas vezes
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(registration.update).toHaveBeenCalledTimes(4);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('pageshow (app instalado voltando da suspensão) checa na hora', async () => {
    vi.useFakeTimers();
    renderProvider(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    published = NEWER;
    await act(async () => {
      window.dispatchEvent(new Event('pageshow'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole('alertdialog', { name: 'Nova versão disponível' })).toBeInTheDocument();
  });
});

describe('"Verificar atualizações" e "Recarregar o app"', () => {
  it('sem versão nova: toast "Você já está na versão X.Y.Z"', async () => {
    renderProvider();
    await userEvent.click(screen.getByRole('button', { name: 'Verificar atualizações' }));
    expect(await screen.findByText(`Você já está na versão ${APP_VERSION}.`)).toBeInTheDocument();
    expect(registration.update).toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('com versão nova: abre o mesmo aviso (mesmo depois de "Depois")', async () => {
    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    published = NEWER;
    await userEvent.click(screen.getByRole('button', { name: 'Verificar atualizações' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Depois' }));
    await userEvent.click(screen.getByRole('button', { name: 'Verificar atualizações' }));
    expect(await screen.findByRole('alertdialog', { name: 'Nova versão disponível' })).toBeInTheDocument();
  });

  it('sem internet: avisa que não deu para verificar', async () => {
    renderProvider();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await userEvent.click(screen.getByRole('button', { name: 'Verificar atualizações' }));
    expect(await screen.findByText(/Não foi possível verificar agora/)).toBeInTheDocument();
  });

  it('"Recarregar o app": mesma limpeza do OK e recarrega, sem abrir o aviso nem tocar no localStorage', async () => {
    localStorage.setItem('sb-sessao', 'token');
    renderProvider();
    await userEvent.click(screen.getByRole('button', { name: 'Recarregar o app' }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByText('Recarregando o app…')).toBeInTheDocument();
    expect([...cacheNames]).toEqual(['equilibrio-merk-data-v1']);
    expect(localStorage.getItem('sb-sessao')).toBe('token');
  });

  it('aparecem na tela de entrada (discretos) e em Minha conta', async () => {
    const { unmount } = renderApp(PATHS.login, { wrap: (app) => <UpdateProvider reload={reload}>{app}</UpdateProvider> });
    expect(await screen.findByRole('button', { name: 'Verificar atualizações' })).toHaveClass('link-button');
    expect(screen.getByRole('button', { name: 'Recarregar o app' })).toBeInTheDocument();
    unmount();
    renderApp(PATHS.account, { profile: ANA, wrap: (app) => <UpdateProvider reload={reload}>{app}</UpdateProvider> });
    expect(await screen.findByRole('heading', { name: 'Atualizações' })).toBeInTheDocument();
    expect(screen.getByText(`Você está na versão ${APP_VERSION}.`, { exact: false })).toBeInTheDocument();
  });

  it('fora do UpdateProvider não aparecem', async () => {
    renderApp(PATHS.login);
    await screen.findByRole('button', { name: 'Entrar' });
    expect(screen.queryByRole('button', { name: 'Verificar atualizações' })).not.toBeInTheDocument();
  });
});
