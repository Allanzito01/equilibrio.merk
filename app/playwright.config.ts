import { defineConfig, devices } from '@playwright/test';

// Os testes E2E rodam contra o BUILD de produção servido pelo `vite preview`,
// que aplica os mesmos cabeçalhos de public/_headers (CSP inclusive).
// Porta própria (a 4173 padrão do Vite pode estar ocupada por outro app da máquina).
const PORT = Number(process.env.E2E_PORT ?? 4391);

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'smoke',
      testMatch: /smoke\.spec\.ts/,
      use: { ...devices['Pixel 7'], browserName: 'chromium' },
    },
    {
      name: 'screenshots',
      testMatch: /screenshots\.spec\.ts/,
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    // Nunca reaproveitar: garante que os testes rodam contra ESTE build, não um servidor alheio.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
