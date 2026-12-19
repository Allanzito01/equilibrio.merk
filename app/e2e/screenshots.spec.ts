import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from '@playwright/test';

// Gera as capturas da tela-exemplo (390px, claro e escuro) em docs/design/.
const outDir = fileURLToPath(new URL('../../docs/design/', import.meta.url));
mkdirSync(outDir, { recursive: true });

for (const scheme of ['light', 'dark'] as const) {
  test(`captura /exemplo — ${scheme === 'light' ? 'claro' : 'escuro'}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    // mesma composição da tela aprovada pelo dono (aviso de cookies já visto)
    await page.addInitScript(() => localStorage.setItem('equilibrio-merk-aviso-cookies', '1.0'));
    await page.goto('/exemplo');
    await page.getByRole('region', { name: 'Total da compra' }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    // O rodapé (total + crédito) é "sticky": numa captura fullPage o Chromium o desenharia
    // na posição da primeira tela. Esticamos a janela até a altura do documento para que ele
    // apareça no fim da página, como o usuário vê ao rolar até o final.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: 390, height });
    await page.screenshot({
      path: `${outDir}exemplo-${scheme === 'light' ? 'claro' : 'escuro'}.png`,
      animations: 'disabled',
    });
  });
}
