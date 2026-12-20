import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Capturas 390px das telas da Parte 3 (build "e2e", dados simulados da "ana") em docs/design/p3/.
const outDir = fileURLToPath(new URL('../../docs/design/p3/', import.meta.url));
mkdirSync(outDir, { recursive: true });

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.max(height, 844) });
  await page.screenshot({ path: `${outDir}${name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
}

async function dark(page: Page, name: string) {
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await shot(page, name);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

test.beforeEach(async ({ page }) => {
  await skipCookieNotice(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

test('mercados, último preço, sugestões, comparar e finalizar com mercado (claro e escuro)', async ({ page }) => {
  await loginOk(page, 'ana', PASS);
  await page.goto('/mercados');
  await page.getByRole('list', { name: 'Mercados' }).waitFor();
  await shot(page, '01-meus-mercados');
  await dark(page, '02-meus-mercados-escuro');

  await page.goto('/');
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await page.getByText(/último R\$/).first().waitFor();
  await shot(page, '03-lista-ultimo-preco');

  const name = page.getByRole('combobox', { name: 'Adicionar item' });
  await name.fill('pa');
  await page.getByRole('listbox').waitFor();
  await name.press('ArrowDown');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${outDir}04-sugestoes.png`, animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.screenshot({ path: `${outDir}05-sugestoes-escuro.png`, animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await name.press('Escape');
  await name.fill('');

  await page.getByRole('button', { name: 'Editar Esponja' }).click();
  await page.getByRole('group', { name: 'Último preço pago' }).scrollIntoViewIfNeeded();
  await shot(page, '06-editor-ultimo-preco');
  await page.getByRole('button', { name: 'Fechar Esponja' }).click();

  await page.getByRole('button', { name: 'Editar nome, limite e mercado' }).click();
  await shot(page, '07-ajustes-mercado-da-lista');
  await page.getByRole('button', { name: 'Fechar edição da lista' }).click();

  await page.getByRole('button', { name: 'Finalizar compra' }).click();
  await page.getByLabel('Mercado desta compra').scrollIntoViewIfNeeded();
  await shot(page, '08-finalizar-com-mercado');
  await page.getByRole('button', { name: 'Cancelar' }).click();

  await page.getByRole('link', { name: 'Comparar mercados' }).click();
  await page.getByRole('list', { name: 'Mercados comparados' }).waitFor();
  await shot(page, '09-comparar-mercados');
  await dark(page, '10-comparar-mercados-escuro');
});
