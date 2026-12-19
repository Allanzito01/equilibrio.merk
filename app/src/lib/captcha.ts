import { useCallback, useState } from 'react';

/*
 * Cloudflare Turnstile (QA-01) — PREPARADO E DESLIGADO.
 * Só liga quando existir VITE_CAPTCHA_SITE_KEY (chave PÚBLICA do site; decisão do dono).
 * Sem a chave: nenhum elemento na tela, nenhum script de terceiros carregado e a CSP do build
 * não libera a Cloudflare. O token vai em `captchaToken` para login/register, que o repassam
 * ao GoTrue (docs/api.md, item QA-01).
 */

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export interface TurnstileOptions {
  sitekey: string;
  callback: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  theme?: 'auto' | 'light' | 'dark';
  language?: string;
  appearance?: 'always' | 'execute' | 'interaction-only';
}

export interface TurnstileApi {
  render: (el: HTMLElement, options: TurnstileOptions) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

export function captchaSiteKey(): string | null {
  const key = import.meta.env.VITE_CAPTCHA_SITE_KEY?.trim();
  return key ? key : null;
}

let loading: Promise<TurnstileApi> | null = null;

/** Carrega o script da Cloudflare uma única vez (arquivo externo; nada inline). */
export function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (loading) return loading;
  loading = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.addEventListener('load', () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile'))));
    script.addEventListener('error', () => reject(new Error('turnstile')));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    loading = null; // permite tentar de novo depois
    throw err;
  });
  return loading;
}

/** Só para testes. */
export function resetTurnstileLoader() {
  loading = null;
}

/** Estado do captcha numa tela: token atual e "reset" depois de cada tentativa (tokens valem uma vez). */
export function useCaptcha() {
  const [enabled] = useState(() => captchaSiteKey() !== null);
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const reset = useCallback(() => {
    setToken(null);
    setResetKey((k) => k + 1);
  }, []);
  return { enabled, token, setToken, resetKey, reset };
}

export const CAPTCHA_MISSING = 'Confirme a verificação “não sou um robô” antes de continuar.';
