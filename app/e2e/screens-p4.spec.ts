import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Capturas 390px das telas da Parte 4 (build "e2e", dados simulados da "ana") em docs/design/p4/.
const outDir = fileURLToPath(new URL('../../docs/design/p4/', import.meta.url));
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

test('link compartilhado: marcas, painel do dono, aviso e tela de quem recebe (claro e escuro)', async ({ page }) => {
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await page.getByTestId('shopper-mark').first().waitFor();
  await shot(page, '01-lista-com-marcas');

  await page.getByRole('button', { name: 'Compartilhar' }).click();
  await page.getByRole('button', { name: 'Gerar outro link' }).click();
  await page.getByRole('button', { name: 'Sim, gerar outro link' }).click();
  const url = await page.getByLabel('Link da lista').inputValue();
  await page.getByRole('region', { name: 'Compartilhar a lista' }).scrollIntoViewIfNeeded();
  await shot(page, '02-compartilhar-link-gerado');
  await dark(page, '03-compartilhar-link-gerado-escuro');

  await page.goto(url);
  await page.getByRole('heading', { name: 'Você recebeu uma lista de compras' }).waitFor();
  await shot(page, '04-comprador-aviso');
  await dark(page, '05-comprador-aviso-escuro');

  await page.getByLabel('Apelido (opcional)').fill('Joana');
  await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('heading', { name: 'Compra do mês', level: 1 }).waitFor();
  await shot(page, '06-comprador-lista');
  await dark(page, '07-comprador-lista-escuro');

  await page.getByRole('button', { name: 'Sair desta lista' }).click();
  await page.getByRole('button', { name: 'Sim, sair desta lista' }).click();
  await page.getByText('Você saiu desta lista').waitFor();
  await page.goto('/');
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await page.getByRole('button', { name: 'Compartilhar' }).click();
  await page.getByRole('button', { name: 'Cancelar link' }).click();
  await page.getByRole('button', { name: 'Sim, cancelar o link' }).click();
  await page.getByTestId('share-status').filter({ hasText: 'cancelado' }).waitFor();
  await page.goto(url);
  await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByText('Este link não vale mais').waitFor();
  await shot(page, '08-link-nao-vale-mais');
});
