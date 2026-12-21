import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, installFakeSpeech, loginOk, say, skipCookieNotice } from './support/helpers';

// Capturas 390px das telas da Parte 5 (build "e2e", dados simulados da "ana") em docs/design/p5/.
const outDir = fileURLToPath(new URL('../../docs/design/p5/', import.meta.url));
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

async function openList(page: Page) {
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await page.getByRole('form', { name: 'Novo item' }).waitFor();
}

async function top(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${outDir}${name}.png`, animations: 'disabled' });
}

test('lista por voz: botão, aviso, ouvindo, resumo e desfazer (claro e escuro)', async ({ page }) => {
  await installFakeSpeech(page);
  await openList(page);
  await top(page, '01-botao-microfone');
  await page.getByRole('button', { name: 'Falar os itens' }).click();
  await page.getByRole('region', { name: 'Antes de usar a voz' }).waitFor();
  await shot(page, '02-aviso-microfone');
  await dark(page, '03-aviso-microfone-escuro');
  await page.getByRole('button', { name: 'Usar a voz' }).click();
  await page.evaluate(() => {
    const rec = (window as unknown as { __rec?: { onresult: ((e: unknown) => void) | null } }).__rec;
    rec?.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: false, length: 1, 0: { transcript: 'dois quilos de arroz, um pacote' } } } });
  });
  await top(page, '04-ouvindo');
  await say(page, 'dois quilos de arroz, um pacote de café e três leites');
  await page.getByRole('button', { name: 'Parar de ouvir' }).click();
  await page.getByRole('form', { name: 'Confira os itens falados' }).waitFor();
  await shot(page, '05-resumo-editavel');
  await dark(page, '06-resumo-editavel-escuro');
  await page.getByRole('form', { name: 'Confira os itens falados' }).getByRole('button', { name: 'Adicionar' }).click();
  await page.getByRole('button', { name: 'Desfazer' }).waitFor();
  await top(page, '07-adicionados-desfazer');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await top(page, '08-adicionados-desfazer-escuro');
});

test('navegador sem reconhecimento de voz: dica no lugar do botão', async ({ page }) => {
  await openList(page);
  await top(page, '09-sem-suporte');
});
