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

/** Marca o aviso de cookies como visto (os testes do aviso não usam isto). */
export async function skipCookieNotice(page: Page) {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('e2e-cookie-ok')) {
      localStorage.setItem('equilibrio-merk-aviso-cookies', '1.0');
      sessionStorage.setItem('e2e-cookie-ok', '1');
    }
  });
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
