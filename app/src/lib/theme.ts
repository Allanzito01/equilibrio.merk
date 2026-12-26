import { useSyncExternalStore } from 'react';

/**
 * Tema do app: Automático (igual ao celular), Claro ou Escuro. Guardado neste aparelho
 * (localStorage `eq.theme`; sem servidor, sem dado pessoal). Vale também na tela de entrada.
 *
 * O `<html>` sempre recebe `data-theme="light|dark"` (o tema EM USO) e `data-theme-mode`
 * (a escolha). Os tokens respondem a `[data-theme='dark']`.
 * Sem piscar: public/theme-boot.js (script clássico e bloqueante no <head>, servido pelo próprio
 * site; a CSP segue script-src 'self') faz o mesmo antes da 1ª pintura. Este módulo repete ao
 * carregar (idempotente), acompanha a troca do tema do aparelho no Automático e o theme-color.
 */
export type ThemeChoice = 'auto' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'eq.theme';
/** Cor da barra do navegador/sistema em cada tema (iguais às do index.html). */
export const THEME_COLORS: Record<Theme, string> = { light: '#1f8a4c', dark: '#0e1411' };

const DARK_QUERY = '(prefers-color-scheme: dark)';
const listeners = new Set<() => void>();

function media(): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;
}

export function readThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function resolveTheme(choice: ThemeChoice): Theme {
  if (choice !== 'auto') return choice;
  return media()?.matches ? 'dark' : 'light';
}

/** Aplica no `<html>` e na barra do sistema (theme-color). */
export function applyTheme(choice: ThemeChoice = readThemeChoice()): Theme {
  const theme = resolveTheme(choice);
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.themeMode = choice;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    // Automático: cada meta vale para o seu media (claro/escuro). Forçado: as duas na cor escolhida.
    const own = (meta.getAttribute('media') ?? '').includes('dark') ? THEME_COLORS.dark : THEME_COLORS.light;
    meta.content = choice === 'auto' ? own : THEME_COLORS[theme];
  }
  const scheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (scheme) scheme.content = choice === 'auto' ? 'light dark' : theme;
  return theme;
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'auto') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    /* sem armazenamento: vale até fechar a página */
    memoryChoice = choice;
  }
  applyTheme(choice === 'auto' ? 'auto' : choice);
  listeners.forEach((fn) => fn());
}

let memoryChoice: ThemeChoice | null = null;
const currentChoice = (): ThemeChoice => memoryChoice ?? readThemeChoice();

/** Liga uma vez: aplica, acompanha o aparelho (Automático) e outras abas. Devolve como desligar. */
export function startTheme(): () => void {
  applyTheme(currentChoice());
  const mq = media();
  const onSystem = () => {
    if (currentChoice() === 'auto') {
      applyTheme('auto');
      listeners.forEach((fn) => fn());
    }
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    applyTheme(currentChoice());
    listeners.forEach((fn) => fn());
  };
  mq?.addEventListener?.('change', onSystem);
  window.addEventListener('storage', onStorage);
  return () => {
    mq?.removeEventListener?.('change', onSystem);
    window.removeEventListener('storage', onStorage);
  };
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** A escolha atual (para o controle de Aparência). */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, currentChoice, () => 'auto');
}

/** Só para testes: esquece a escolha em memória. */
export function resetThemeForTests(): void {
  memoryChoice = null;
}
