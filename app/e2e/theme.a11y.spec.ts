import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Tema escolhido em Minha conta › Aparência (Automático · Claro · Escuro), salvo no aparelho.
async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    label,
  ).toEqual([]);
}

/** Registra violações de CSP (nenhuma é esperada: o tema vem de /theme-boot.js, script-src 'self'). */
async function watchCsp(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
}
const cspViolations = (page: Page) => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp);
const htmlTheme = (page: Page) => page.locator('html').getAttribute('data-theme');
const bg = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

test('Escuro em Minha conta → recarregar → continua escuro (com o celular no claro)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await watchCsp(page);
  await skipCookieNotice(page);
  await loginOk(page, 'ana', PASS);
  expect(await htmlTheme(page)).toBe('light');
  await page.goto('/conta');
  const card = page.getByRole('region', { name: 'Aparência' });
  await expect(card.getByRole('radio', { name: 'Automático' })).toBeChecked();
  await card.getByRole('radio', { name: 'Escuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await bg(page)).toBe('rgb(14, 20, 17)');

  await page.reload();
  await expect(page.getByRole('region', { name: 'Aparência' }).getByRole('radio', { name: 'Escuro' })).toBeChecked();
  expect(await htmlTheme(page)).toBe('dark');
  expect(await page.locator('meta[name="theme-color"]').first().getAttribute('content')).toBe('#0e1411');
  expect(await cspViolations(page)).toEqual([]);
});

test('sem piscar: o tema já está no <html> antes do app montar (theme-boot.js, CSP só self)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await watchCsp(page);
  await skipCookieNotice(page);
  await page.addInitScript(() => {
    localStorage.setItem('eq.theme', 'dark');
    // no 1º DOMContentLoaded o módulo do app (type=module, deferido) ainda não rodou
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { __early: string | undefined }).__early = document.documentElement.dataset.theme;
      (window as unknown as { __rootEmpty: boolean }).__rootEmpty = !document.getElementById('root')?.hasChildNodes();
    });
  });
  await page.goto('/entrar');
  await page.getByRole('button', { name: 'Entrar' }).waitFor();
  expect(await page.evaluate(() => (window as unknown as { __early: string }).__early)).toBe('dark');
  expect(await page.evaluate(() => (window as unknown as { __rootEmpty: boolean }).__rootEmpty)).toBe(true);
  expect(await cspViolations(page)).toEqual([]);
});

test('tela de entrada: link discreto troca o tema sem login; Automático volta a seguir o celular', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await skipCookieNotice(page);
  await page.goto('/entrar');
  expect(await htmlTheme(page)).toBe('dark');
  await page.getByText('Aparência: Automático').click();
  await page.getByRole('radio', { name: 'Claro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  expect(await htmlTheme(page)).toBe('light');
  await page.getByText('Aparência: Claro').click();
  await page.getByRole('radio', { name: 'Automático' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

// Axe com cada tema FORÇADO, com o celular no tema oposto.
for (const [forced, system] of [
  ['dark', 'light'],
  ['light', 'dark'],
] as const) {
  test(`axe com tema ${forced === 'dark' ? 'Escuro' : 'Claro'} forçado (celular no ${system === 'dark' ? 'escuro' : 'claro'})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: system });
    await skipCookieNotice(page);
    await page.addInitScript((t) => localStorage.setItem('eq.theme', t), forced);
    await page.goto('/entrar');
    await page.getByText(`Aparência: ${forced === 'dark' ? 'Escuro' : 'Claro'}`).click();
    expect(await htmlTheme(page)).toBe(forced);
    await audit(page, `entrar (${forced})`);
    await loginOk(page, 'ana', PASS);
    for (const path of ['/', '/conta', '/historico']) {
      await page.goto(path);
      await page.getByRole('contentinfo').waitFor();
      expect(await htmlTheme(page)).toBe(forced);
      await audit(page, `${path} (${forced})`);
    }
    await page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link').first().click();
    await page.getByRole('article', { name: /Extrato da compra/ }).waitFor();
    await audit(page, `extrato (${forced})`);
  });
}
