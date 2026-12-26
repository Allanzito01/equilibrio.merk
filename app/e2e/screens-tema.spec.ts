import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Capturas do tema (Minha conta › Aparência) em docs/design/tema/ (build "e2e", dados da "ana").
const dir = fileURLToPath(new URL('../../docs/design/tema/', import.meta.url));
mkdirSync(dir, { recursive: true });

async function shot(page: Page, name: string, full = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${dir}${name}.png`, fullPage: full, animations: 'disabled' });
}

test('tema: entrada, Minha conta, lista e extrato em Claro e Escuro', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await skipCookieNotice(page);
  await page.goto('/entrar');
  await page.getByText('Aparência: Automático').click();
  await shot(page, 'entrar-aparencia-claro', true);
  await page.getByRole('radio', { name: 'Escuro' }).click();
  await shot(page, 'entrar-aparencia-escuro', true);

  await loginOk(page, 'ana', PASS);
  for (const [theme, label] of [
    ['light', 'claro'],
    ['dark', 'escuro'],
  ] as const) {
    await page.evaluate((t) => localStorage.setItem('eq.theme', t), theme);
    await page.goto('/conta');
    await page.getByRole('region', { name: 'Aparência' }).scrollIntoViewIfNeeded();
    await shot(page, `conta-aparencia-${label}`);
    await page.goto('/');
    await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
    await page.getByRole('heading', { level: 1 }).waitFor();
    await shot(page, `lista-${label}`);
    await page.goto('/historico');
    await page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link').first().click();
    await page.getByRole('article', { name: /Extrato da compra/ }).waitFor();
    await shot(page, `extrato-${label}`);
  }
});
