import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { skipCookieNotice } from './support/helpers';

// QA (docs/reviews/p4.md, "Telas (v0.8.2)"): o que o a11y.spec.ts não cobre na tela do link —
// os estados "Este link não vale mais" (código ruim, link cancelado) — e o fragmento num
// navegador de verdade (barra, histórico, aparelho). Roda no projeto a11y (simulado).
const SAMPLE = 'exemplo-de-link-do-comprador-ana-0123456789';

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), label).toEqual([]);
}

async function deviceText(page: Page) {
  return page.evaluate(() =>
    JSON.stringify([
      Object.entries({ ...localStorage }).filter(([k]) => k !== 'equilibrio-merk-mock-db'),
      Object.entries({ ...sessionStorage }),
    ]),
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`QA P4 · tema ${scheme === 'light' ? 'claro' : 'escuro'}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await skipCookieNotice(page);
    });

    test('link incompleto e link que não vale: mensagens acessíveis; o código sai da barra e do histórico', async ({ page }) => {
      await page.goto(`/compartilhada#c=curto`);
      await expect(page.getByText('Este link não vale mais')).toBeVisible();
      expect(new URL(page.url()).hash).toBe('');
      await audit(page, 'compartilhada/incompleto');

      await page.goto(`/compartilhada#c=${'A'.repeat(43)}`);
      expect(new URL(page.url()).hash).toBe('');
      await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
      await page.getByRole('button', { name: 'Continuar' }).click();
      await expect(page.getByText('Este link não vale mais')).toBeVisible();
      await audit(page, 'compartilhada/não vale');
      // Voltar no histórico não traz o código de volta (replaceState, não pushState).
      await page.goBack();
      expect(page.url()).not.toContain('#c=');
    });

    test('link de exemplo num navegador de verdade: nada com o código no aparelho; a lista e o aviso de link morto passam no axe', async ({ page }) => {
      await page.goto(`/compartilhada#c=${SAMPLE}`);
      await page.getByRole('heading', { name: 'Você recebeu uma lista de compras' }).waitFor();
      expect(page.url()).not.toContain(SAMPLE);
      await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
      await page.getByRole('button', { name: 'Continuar' }).click();
      await page.getByRole('heading', { name: 'Compra do mês', level: 1 }).waitFor();
      expect(await deviceText(page)).not.toContain(SAMPLE);
      // O dono cancela (no "banco" simulado, que mora no mesmo aparelho): a releitura de 10 s encerra.
      await page.evaluate(() => {
        const db = JSON.parse(localStorage.getItem('equilibrio-merk-mock-db') ?? '{}') as { shareLinks?: { status: string; cancelledAt: string | null }[] };
        for (const l of db.shareLinks ?? []) if (l.status === 'active') Object.assign(l, { status: 'cancelled', cancelledAt: new Date().toISOString() });
        localStorage.setItem('equilibrio-merk-mock-db', JSON.stringify(db));
      });
      await expect(page.getByText('Este link não vale mais')).toBeVisible({ timeout: 15_000 });
      await audit(page, 'compartilhada/link morto');
      expect(await page.evaluate(() => localStorage.getItem('equilibrio-merk-shared-session'))).toBeNull();
    });

    test('[QA-42] /compartilhada/#c=… (barra no fim): o código também sai da barra', async ({ page }) => {
      test.fail(true, 'QA-42 aberto: captureShareCode compara o caminho cru; o roteador aceita a barra no fim');
      await page.goto(`/compartilhada/#c=${SAMPLE}`);
      await page.getByRole('contentinfo').waitFor();
      expect(page.url()).not.toContain(SAMPLE);
    });
  });
}
