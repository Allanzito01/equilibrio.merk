import { readFileSync } from 'node:fs';
import { expect, type ConsoleMessage, type Page } from '@playwright/test';

/** Contas do modo simulado (src/lib/mock-store.ts) — só existem no navegador. */
export const PASS = 'senha-de-teste-123';
export const ADMIN_PASS = 'senha-admin-de-teste-123';

/** Junta erros do console e violações de CSP para conferir no fim do teste. */
export function collectProblems(page: Page) {
  const problems: string[] = [];
  page.on('console', (msg: ConsoleMessage) => {
    if (msg.type() === 'error' || /Content Security Policy/i.test(msg.text())) problems.push(msg.text());
  });
  page.on('pageerror', (err) => problems.push(err.message));
  return problems;
}

/** Versão atual do aviso de cookies (a mesma "**Versão:**" de docs/legal/avisos.md que o app lê). */
export const COOKIE_NOTICE_VERSION =
  /\*\*Versão:\*\*\s*([\d.]+)/.exec(readFileSync(new URL('../../../docs/legal/avisos.md', import.meta.url), 'utf8'))?.[1] ?? '1.0';

/** Marca o aviso de cookies como visto (os testes do aviso não usam isto). */
export async function skipCookieNotice(page: Page) {
  await page.addInitScript((version) => {
    if (!sessionStorage.getItem('e2e-cookie-ok')) {
      localStorage.setItem('equilibrio-merk-aviso-cookies', version);
      sessionStorage.setItem('e2e-cookie-ok', '1');
    }
  }, COOKIE_NOTICE_VERSION);
}

export async function login(page: Page, username: string, password: string) {
  await page.goto('/entrar');
  await page.getByLabel('Usuário').fill(username);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

export async function loginOk(page: Page, username: string, password: string) {
  await login(page, username, password);
  await expect(page.getByRole('heading', { name: `Olá, ${username}!` })).toBeVisible();
}

export async function logout(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sair' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
}

/**
 * Web Speech API simulada no navegador (Parte 5, D9). `say(page, texto)` entrega um resultado
 * final; nada de áudio de verdade.
 */
export async function installFakeSpeech(page: Page) {
  await page.addInitScript(() => {
    type Handler = ((e: unknown) => void) | null;
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      maxAlternatives = 0;
      onresult: Handler = null;
      onerror: Handler = null;
      onend: (() => void) | null = null;
      started = false;
      constructor() {
        (window as unknown as { __rec: FakeRecognition }).__rec = this;
      }
      start() {
        this.started = true;
      }
      stop() {
        if (!this.started) return;
        this.started = false;
        this.onend?.();
      }
      abort() {
        this.stop();
      }
    }
    (window as unknown as { SpeechRecognition: unknown }).SpeechRecognition = FakeRecognition;
  });
}

export async function say(page: Page, transcript: string) {
  await page.evaluate((t) => {
    const rec = (window as unknown as { __rec?: { onresult: ((e: unknown) => void) | null } }).__rec;
    rec?.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, length: 1, 0: { transcript: t } } } });
  }, transcript);
}
