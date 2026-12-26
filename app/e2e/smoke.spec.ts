import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { collectProblems, skipCookieNotice } from './support/helpers';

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
  await skipCookieNotice(page);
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

/* ---------- Aviso de atualização (service worker real do build de produção) ---------- */

const rootVersion = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

/** Marca no sessionStorage (sobrevive ao reload) se o app desregistrou o SW (caminho "Ctrl+F5"). */
async function watchUnregister(page: Page) {
  await page.addInitScript(() => {
    const original = ServiceWorkerRegistration.prototype.unregister;
    ServiceWorkerRegistration.prototype.unregister = function (this: ServiceWorkerRegistration) {
      sessionStorage.setItem('e2e-unregistered', '1');
      return original.call(this);
    };
  });
}
const unregistered = (page: Page) => page.evaluate(() => sessionStorage.getItem('e2e-unregistered'));

/** Espera o SW controlar a página (primeira visita: registra, ativa e assume). */
async function swReady(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>((resolve) => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }));
    }
  });
}

test('version.json: versão da raiz, sem cache do service worker', async ({ request }) => {
  const response = await request.get('/version.json');
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ version: rootVersion });
});

test('"Verificar atualizações" na entrada: sem versão nova mostra a versão atual', async ({ page }) => {
  await skipCookieNotice(page);
  await page.goto('/entrar');
  await swReady(page);
  await page.getByRole('button', { name: 'Verificar atualizações' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Você já está na versão ${rootVersion}.` })).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('rede de segurança: version.json mais novo abre o aviso; OK limpa os caches e recarrega sem apagar o localStorage', async ({ page }) => {
  const problems = collectProblems(page);
  await skipCookieNotice(page);
  await watchUnregister(page);
  await page.goto('/entrar');
  await swReady(page);
  expect(await page.evaluate(async () => (await caches.keys()).some((k) => k.startsWith('workbox-precache')))).toBe(true);
  await page.evaluate(() => {
    localStorage.setItem('e2e-marcador', 'sessão e fila ficam');
    (window as unknown as { __antes?: boolean }).__antes = true;
  });

  await page.route('**/version.json*', (route) => route.fulfill({ contentType: 'application/json', body: '{"version":"99.0.0"}' }));
  await page.getByRole('button', { name: 'Verificar atualizações' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Nova versão disponível' });
  await expect(dialog).toContainText('O equilibrio.merk foi atualizado para a versão 99.0.0. Toque em OK para carregar as novidades.');
  await expect(page.getByRole('button', { name: 'OK, atualizar' })).toBeFocused();

  await page.getByRole('button', { name: 'Depois' }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Verificar atualizações' }).click();
  await expect(dialog).toBeVisible();

  await page.unroute('**/version.json*'); // depois do reload, a versão publicada volta a ser a atual
  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'OK, atualizar' }).click()]);
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __antes?: boolean }).__antes)).toBeUndefined(); // recarregou
  expect(await page.evaluate(() => localStorage.getItem('e2e-marcador'))).toBe('sessão e fila ficam');
  expect(await unregistered(page)).toBe('1'); // sem SW novo: Ctrl+F5 de verdade
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await swReady(page); // registrou de novo e voltou a guardar o app para usar offline
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).some((k) => k.startsWith('workbox-precache')))).toBe(true);
  expect(problems).toEqual([]);
});

test('SW novo publicado com o app aberto: aviso → OK → o SW novo assume e a página recarrega', async ({ page }) => {
  await skipCookieNotice(page);
  await watchUnregister(page);
  await page.goto('/entrar');
  await swReady(page);
  await page.evaluate(() => {
    localStorage.setItem('e2e-marcador', 'sessão e fila ficam');
    (window as unknown as { __antes?: boolean }).__antes = true;
  });
  await page.route('**/version.json*', (route) => route.fulfill({ contentType: 'application/json', body: '{"version":"99.0.0"}' }));

  // "Publica" um SW novo: outro endereço de script conta como versão nova para o navegador
  // (o Playwright não intercepta o download do sw.js feito pelo registration.update()).
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js?v=2', { scope: '/' }).then(() => undefined));
  const dialog = page.getByRole('alertdialog', { name: 'Nova versão disponível' });
  await expect(dialog).toBeVisible({ timeout: 20_000 }); // needRefresh do vite-plugin-pwa
  await expect(dialog).toContainText('versão 99.0.0');
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.scriptURL)).toMatch(/\/sw\.js\?v=2$/);

  await Promise.all([page.waitForEvent('load'), page.getByRole('button', { name: 'OK, atualizar' }).click()]);
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __antes?: boolean }).__antes)).toBeUndefined(); // recarregou
  // O SW NOVO controla a página. (Ao recarregar, o app registra '/sw.js' de novo, outro endereço
  // para o navegador, e aparece mais um SW esperando: efeito só do truque do ?v=2 deste teste.)
  const controller = await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null);
  expect(controller).toMatch(/\/sw\.js\?v=2$/);
  expect(await unregistered(page)).toBeNull(); // ativou o SW novo (skipWaiting), sem desregistrar
  expect(await page.evaluate(() => localStorage.getItem('e2e-marcador'))).toBe('sessão e fila ficam');
  // O precache do SW novo ficou: o app continua abrindo sem internet.
  expect(await page.evaluate(async () => (await caches.keys()).some((k) => k.startsWith('workbox-precache')))).toBe(true);
});
