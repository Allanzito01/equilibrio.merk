import { defineConfig, devices } from '@playwright/test';

/*
 * Dois servidores:
 *  - PROD (4391): build de produção, como vai ao ar — smoke e capturas da tela-exemplo.
 *  - E2E  (4392): build no modo "e2e" com VITE_API_MOCK=true — fluxos completos, axe e
 *    capturas da Parte 1 sem servidor real. O modo "production" nunca inclui o mock.
 * Os dois aplicam o _headers GERADO no build (CSP inclusive). O build de produção exige
 * VITE_SUPABASE_URL: aqui vai um endereço local que não responde (127.0.0.1:9), sem tráfego externo. Portas próprias
 * (a 4173 padrão do Vite pode estar ocupada por outro app da máquina) e nunca reaproveitadas.
 */
const PROD_PORT = Number(process.env.E2E_PORT ?? 4391);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4392);
export const E2E_SUPABASE_URL = 'http://127.0.0.1:9';

const phone = { ...devices['Pixel 7'], browserName: 'chromium' as const };
const capture = {
  browserName: 'chromium' as const,
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'smoke', testMatch: /smoke\.spec\.ts/, use: { ...phone, baseURL: `http://localhost:${PROD_PORT}` } },
    { name: 'screenshots', testMatch: /screenshots\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${PROD_PORT}` } },
    { name: 'flows', testMatch: /flows\.spec\.ts/, use: { ...phone, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'a11y', testMatch: /a11y\.spec\.ts/, use: { ...phone, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-p1', testMatch: /screens-p1\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-p2', testMatch: /screens-p2\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-p3', testMatch: /screens-p3\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-p4', testMatch: /screens-p4\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-p5', testMatch: /screens-p5\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-extrato', testMatch: /screens-extrato\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
    { name: 'screenshots-tema', testMatch: /screens-tema\.spec\.ts/, use: { ...capture, baseURL: `http://localhost:${MOCK_PORT}` } },
  ],
  webServer: [
    {
      command: `npm run build && npm run preview -- --port ${PROD_PORT} --strictPort`,
      url: `http://localhost:${PROD_PORT}`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: { VITE_SUPABASE_URL: E2E_SUPABASE_URL, VITE_SUPABASE_ANON_KEY: 'chave-publica-falsa-e2e', VITE_CAPTCHA_SITE_KEY: '' },
    },
    {
      command: `npm run build:e2e && npm run preview -- --outDir dist-e2e --port ${MOCK_PORT} --strictPort`,
      url: `http://localhost:${MOCK_PORT}`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: { VITE_API_MOCK: 'true', VITE_CAPTCHA_SITE_KEY: '' },
    },
  ],
});
