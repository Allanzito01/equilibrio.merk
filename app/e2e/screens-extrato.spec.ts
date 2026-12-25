import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { PASS, loginOk, skipCookieNotice } from './support/helpers';

// Captura do extrato (cupom térmico) de uma compra antiga, claro e escuro lado a lado,
// em docs/design/extrato-termico.png (build "e2e", dados simulados da "ana").
const outFile = fileURLToPath(new URL('../../docs/design/extrato-termico.png', import.meta.url));
mkdirSync(fileURLToPath(new URL('../../docs/design/', import.meta.url)), { recursive: true });

async function capture(page: Page, colorScheme: 'light' | 'dark'): Promise<string> {
  await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
  await page.evaluate(() => document.fonts.ready);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.max(height, 844) });
  const png = await page.screenshot({ animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  return png.toString('base64');
}

test('extrato térmico: claro e escuro', async ({ page, browser }) => {
  await skipCookieNotice(page);
  // Celular com Web Share: mostra o botão "Compartilhar extrato".
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: async () => undefined });
  });
  await loginOk(page, 'ana', PASS);
  await page.goto('/historico');
  await page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link', { name: /Atacadão da Vila/ }).click();
  await page.getByRole('article', { name: /Extrato da compra/ }).waitFor();
  const light = await capture(page, 'light');
  const dark = await capture(page, 'dark');

  const sheet = await browser.newPage({ viewport: { width: 860, height: 600 }, deviceScaleFactor: 2 });
  await sheet.setContent(`<!doctype html><html><body style="margin:0;padding:24px;background:#8a948f;font:600 16px system-ui,sans-serif;color:#fff">
    <div style="display:flex;gap:32px;align-items:flex-start">
      <figure style="margin:0"><figcaption style="margin-bottom:8px">Tema claro</figcaption><img style="width:390px;display:block;border-radius:12px" src="data:image/png;base64,${light}"></figure>
      <figure style="margin:0"><figcaption style="margin-bottom:8px">Tema escuro</figcaption><img style="width:390px;display:block;border-radius:12px" src="data:image/png;base64,${dark}"></figure>
    </div></body></html>`);
  await sheet.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
  await sheet.screenshot({ path: outFile, fullPage: true });
  await sheet.close();
});
