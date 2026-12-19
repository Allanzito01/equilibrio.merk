import { expect, test } from '@playwright/test';
import { collectProblems } from './support/helpers';

// Roda contra o build de PRODUÇÃO (vite preview) com os cabeçalhos de public/_headers.
// Sem .env do Supabase: o app abre, mostra a entrada e não quebra.

test('início sem login leva à entrada, sob a CSP de produção e sem erros no console', async ({ page }) => {
  const problems = collectProblems(page);
  const response = await page.goto('/');
  expect(response?.headers()['content-security-policy']).toContain("script-src 'self'");
  expect(response?.headers()['strict-transport-security']).toContain('max-age=');
  // QA-07: o host EXATO do projeto (vindo do build), sem curinga; captcha desligado
  const connect = /connect-src ([^;]+)/.exec(response?.headers()['content-security-policy'] ?? '')?.[1] ?? '';
  expect(connect.split(' ')).toEqual(["'self'", 'http://127.0.0.1:9', 'ws://127.0.0.1:9']);
  expect(response?.headers()['content-security-policy']).not.toContain('cloudflare');
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByRole('heading', { name: 'equilibrio.merk', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toContainText(/V \d+\.\d+\.\d+/);
  expect(problems).toEqual([]);
});

test('build de produção nunca usa o modo simulado', async ({ page }) => {
  await page.goto('/entrar');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Zerar dados de teste' })).toHaveCount(0);
  await page.getByLabel('Usuário').fill('ana');
  await page.getByLabel('Senha', { exact: true }).fill('senha-de-teste-123');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/entrar$/);
  expect(await page.evaluate(() => localStorage.getItem('equilibrio-merk-mock-db'))).toBeNull();
});

test('/exemplo mostra login, lista e total; navegação interna funciona', async ({ page }) => {
  const problems = collectProblems(page);
  await page.goto('/exemplo');
  await expect(page.getByRole('button', { name: 'Registre-se' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Limpeza' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Total da compra' })).toContainText('82% do limite');

  // a barra de progresso recebe a largura via CSSOM (permitido pela CSP sem 'unsafe-inline')
  await expect(page.locator('.total-footer__bar')).toHaveCSS('width', /.+px/);
  const barWidth = await page.locator('.total-footer__bar').evaluate((el) => el.getBoundingClientRect().width);
  const trackWidth = await page.locator('.total-footer__meter').evaluate((el) => el.getBoundingClientRect().width);
  expect(barWidth / trackWidth).toBeGreaterThan(0.8);
  expect(barWidth / trackWidth).toBeLessThan(0.84);
  expect(problems).toEqual([]);
});

test('alvos de toque têm pelo menos 48px e a fonte base é ≥ 17px', async ({ page }) => {
  await page.goto('/exemplo');
  const fontSize = await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
  expect(fontSize).toBeGreaterThanOrEqual(17);
  for (const name of ['Entrar', 'Registre-se', 'Mostrar senha']) {
    const box = await page.getByRole('button', { name }).boundingBox();
    expect(box?.height ?? 0, name).toBeGreaterThanOrEqual(48);
  }
  const checkRow = await page.locator('.item .checkbox').first().boundingBox();
  expect(checkRow?.height ?? 0).toBeGreaterThanOrEqual(48);
});

test('o total fica logo acima do crédito e o fim da lista não fica escondido', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('equilibrio-merk-aviso-cookies', '1.0'));
  await page.goto('/exemplo/lista');
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const total = await page.getByRole('region', { name: 'Total da compra' }).boundingBox();
  const credit = await page.getByRole('contentinfo').boundingBox();
  const lastItem = await page.locator('.item').last().boundingBox();
  expect(total && credit && lastItem).toBeTruthy();
  if (!total || !credit || !lastItem) return;
  expect(Math.abs(total.y + total.height - credit.y)).toBeLessThanOrEqual(1);
  expect(lastItem.y + lastItem.height).toBeLessThanOrEqual(total.y);
  const viewport = page.viewportSize();
  expect(Math.round(credit.y + credit.height)).toBe(viewport?.height);
});

test('PWA: manifest pt-BR e service worker registrado', async ({ page, request }) => {
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest).toMatchObject({ name: 'equilibrio.merk', lang: 'pt-BR', display: 'standalone', theme_color: '#1f8a4c' });
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
  for (const icon of manifest.icons as { src: string }[]) {
    expect((await request.get(icon.src)).status(), icon.src).toBe(200);
  }

  await page.goto('/entrar');
  const registered = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return Boolean(reg.active);
  });
  expect(registered).toBe(true);
});

test('rota desconhecida cai na página 404 do app (fallback SPA)', async ({ page }) => {
  await page.goto('/qualquer/coisa');
  await expect(page.getByRole('heading', { name: 'Página não encontrada' })).toBeVisible();
});
