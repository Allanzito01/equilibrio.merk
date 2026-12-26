import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PATHS } from './access';
import { applyTheme, readThemeChoice, resetThemeForTests, setThemeChoice, startTheme, THEME_COLORS, THEME_KEY } from './theme';
import { ANA, renderApp } from '../test/render';

/** matchMedia falso: `dark` diz se o aparelho está no tema escuro; `flip` troca e avisa. */
function fakeSystem(dark: boolean) {
  const listeners = new Set<() => void>();
  const mq = {
    get matches() {
      return dark;
    },
    media: '(prefers-color-scheme: dark)',
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => mq });
  return {
    flip(next: boolean) {
      dark = next;
      listeners.forEach((fn) => fn());
    },
  };
}

function addHeadMetas() {
  document.head.insertAdjacentHTML(
    'beforeend',
    `<meta name="theme-color" content="${THEME_COLORS.light}" media="(prefers-color-scheme: light)" data-t>` +
      `<meta name="theme-color" content="${THEME_COLORS.dark}" media="(prefers-color-scheme: dark)" data-t>` +
      '<meta name="color-scheme" content="light dark" data-t>',
  );
}
const metaColors = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')].map((m) => m.content);
const schemeMeta = () => document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content;
const root = document.documentElement;

let stop: (() => void) | undefined;
beforeEach(() => {
  localStorage.clear();
  resetThemeForTests();
  addHeadMetas();
});
afterEach(() => {
  stop?.();
  stop = undefined;
  document.head.querySelectorAll('[data-t]').forEach((m) => m.remove());
  delete root.dataset.theme;
  delete root.dataset.themeMode;
  Reflect.deleteProperty(window, 'matchMedia');
  localStorage.clear();
});

describe('tema: escolha salva neste aparelho', () => {
  it('padrão é Automático (nada guardado) e valor desconhecido vira Automático', () => {
    expect(readThemeChoice()).toBe('auto');
    localStorage.setItem(THEME_KEY, 'roxo');
    expect(readThemeChoice()).toBe('auto');
  });

  it('Escuro: guarda eq.theme, aplica data-theme e as metas da barra do sistema', () => {
    fakeSystem(false);
    setThemeChoice('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.themeMode).toBe('dark');
    expect(metaColors()).toEqual([THEME_COLORS.dark, THEME_COLORS.dark]);
    expect(schemeMeta()).toBe('dark');
  });

  it('Claro com o aparelho escuro fica claro', () => {
    fakeSystem(true);
    setThemeChoice('light');
    expect(root.dataset.theme).toBe('light');
    expect(metaColors()).toEqual([THEME_COLORS.light, THEME_COLORS.light]);
    expect(schemeMeta()).toBe('light');
  });

  it('voltar para Automático apaga a chave e devolve as metas por media', () => {
    fakeSystem(true);
    setThemeChoice('light');
    setThemeChoice('auto');
    expect(localStorage.getItem(THEME_KEY)).toBeNull();
    expect(root.dataset.theme).toBe('dark');
    expect(root.dataset.themeMode).toBe('auto');
    expect(metaColors()).toEqual([THEME_COLORS.light, THEME_COLORS.dark]);
    expect(schemeMeta()).toBe('light dark');
  });

  it('Automático acompanha a troca do tema do aparelho (matchMedia)', () => {
    const sys = fakeSystem(false);
    stop = startTheme();
    expect(root.dataset.theme).toBe('light');
    sys.flip(true);
    expect(root.dataset.theme).toBe('dark');
    sys.flip(false);
    expect(root.dataset.theme).toBe('light');
  });

  it('escolha forçada ignora a troca do aparelho', () => {
    const sys = fakeSystem(false);
    stop = startTheme();
    setThemeChoice('light');
    sys.flip(true);
    expect(root.dataset.theme).toBe('light');
  });

  it('ao abrir, aplica o que estava guardado (idempotente com o script do index.html)', () => {
    fakeSystem(false);
    localStorage.setItem(THEME_KEY, 'dark');
    stop = startTheme();
    expect(root.dataset.theme).toBe('dark');
    expect(applyTheme()).toBe('dark');
  });

  it('troca feita em outra aba chega por storage', () => {
    fakeSystem(false);
    stop = startTheme();
    localStorage.setItem(THEME_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_KEY }));
    expect(root.dataset.theme).toBe('dark');
  });
});

describe('Aparência em Minha conta', () => {
  it('3 opções acessíveis (radios nativos num grupo com nome), Automático marcado por padrão', async () => {
    fakeSystem(false);
    renderApp(PATHS.account, { profile: ANA });
    const card = await screen.findByRole('region', { name: 'Aparência' });
    const group = within(card).getByRole('group', { name: 'Tema' });
    expect(group).toHaveAccessibleDescription('Automático segue o tema do celular. Fica salvo só neste aparelho.');
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual(['Automático', 'Claro', 'Escuro']);
    expect(within(group).getByRole('radio', { name: 'Automático' })).toBeChecked();
  });

  it('tocar em Escuro aplica na hora e guarda; o controle reflete a escolha', async () => {
    fakeSystem(false);
    renderApp(PATHS.account, { profile: ANA });
    const card = await screen.findByRole('region', { name: 'Aparência' });
    await userEvent.click(within(card).getByRole('radio', { name: 'Escuro' }));
    expect(root.dataset.theme).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(within(card).getByRole('radio', { name: 'Escuro' })).toBeChecked();
    // teclado: os radios nativos têm foco e a mesma escolha pelo espaço
    within(card).getByRole('radio', { name: 'Claro' }).focus();
    await userEvent.keyboard(' ');
    expect(root.dataset.theme).toBe('light');
    expect(within(card).getByRole('radio', { name: 'Claro' })).toBeChecked();
  });
});

describe('Aparência na tela de entrada', () => {
  it('link discreto abre a mesma escolha; vale sem login', async () => {
    fakeSystem(false);
    renderApp(PATHS.login);
    const summary = await screen.findByText('Aparência: Automático');
    await userEvent.click(summary);
    await userEvent.click(screen.getByRole('radio', { name: 'Escuro' }));
    expect(root.dataset.theme).toBe('dark');
    expect(screen.getByText('Aparência: Escuro')).toBeInTheDocument();
    await act(async () => setThemeChoice('auto'));
    expect(screen.getByText('Aparência: Automático')).toBeInTheDocument();
  });
});
