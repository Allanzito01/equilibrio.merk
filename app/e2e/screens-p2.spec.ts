import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Capturas 390px das telas da Parte 2 (build "e2e", dados simulados da "ana") em docs/design/p2/.
const outDir = fileURLToPath(new URL('../../docs/design/p2/', import.meta.url));
mkdirSync(outDir, { recursive: true });

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.max(height, 844) });
  await page.screenshot({ path: `${outDir}${name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
}

test.beforeEach(async ({ page }) => {
  await skipCookieNotice(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

test('listas: início, lista, editar item, finalizar, sem internet, lixeira, histórico (claro e escuro)', async ({ page, context }) => {
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).waitFor();
  await shot(page, '01-minhas-listas');
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await page.getByRole('region', { name: 'Total da compra' }).waitFor();
  await shot(page, '02-lista');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await shot(page, '03-lista-escuro');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.getByRole('checkbox', { name: /Feijão carioca/ }).check();
  await page.getByRole('checkbox', { name: /Pão francês/ }).check();
  await page.getByRole('checkbox', { name: /Detergente/ }).check();
  await shot(page, '04-lista-itens-marcados');
  await page.getByRole('button', { name: 'Editar Ovos' }).click();
  await page.getByRole('form', { name: 'Editar o item Ovos' }).scrollIntoViewIfNeeded();
  await shot(page, '05-editar-item');
  await page.getByRole('button', { name: 'Fechar Ovos' }).click();
  await page.getByRole('button', { name: 'Finalizar compra' }).click();
  await page.getByRole('heading', { name: 'Finalizar compra' }).scrollIntoViewIfNeeded();
  await shot(page, '06-finalizar');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await context.setOffline(true);
  await page.getByLabel('Adicionar item').fill('Leite');
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await page.getByText(/Sem internet/).waitFor();
  await shot(page, '07-sem-internet');
  await context.setOffline(false);
  await page.getByRole('button', { name: 'Apagar sublista Limpeza' }).click();
  await page.goto('/lixeira');
  await page.getByRole('list', { name: 'Sublistas' }).waitFor();
  await shot(page, '08-lixeira');
  await page.goto('/historico');
  await page.getByRole('list', { name: 'Compras finalizadas' }).waitFor();
  await shot(page, '09-historico');
  await page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link').first().click();
  await page.getByRole('list', { name: 'Itens da compra' }).waitFor();
  await shot(page, '10-compra');
});
