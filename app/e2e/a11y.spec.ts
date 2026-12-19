import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_PASS, PASS, loginOk } from './support/helpers';

// Acessibilidade (axe, regras WCAG 2.x A/AA): nenhuma violação séria ou crítica.
async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    label,
  ).toEqual([]);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`tema ${scheme === 'light' ? 'claro' : 'escuro'}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
    });

    test('telas públicas', async ({ page }) => {
      for (const path of ['/entrar', '/registrar', '/aguardando', '/fale-conosco', '/termos', '/politica', '/nao-existe']) {
        await page.goto(path);
        await page.getByRole('contentinfo').waitFor();
        await audit(page, path); // inclui o aviso de cookies na primeira visita
      }
    });

    test('telas de quem está logado', async ({ page }) => {
      await loginOk(page, 'ana', PASS);
      for (const path of ['/', '/conta', '/trocar-senha', '/fale-conosco']) {
        await page.goto(path);
        await page.getByRole('contentinfo').waitFor();
        await audit(page, path);
      }
    });

    test('painel do administrador (todas as abas) e senha provisória', async ({ page }) => {
      await loginOk(page, 'admin', ADMIN_PASS);
      await page.goto('/admin');
      await page.getByRole('list', { name: 'Usuários' }).waitFor();
      await audit(page, 'admin/usuários');
      await page.getByRole('button', { name: 'Gerar senha provisória para ana' }).click();
      await page.getByRole('button', { name: 'Sim, gerar senha' }).click();
      await page.locator('code.secret').waitFor();
      await audit(page, 'admin/senha provisória');
      await page.getByRole('tab', { name: /Segurança/ }).click();
      await page.getByRole('list', { name: 'Histórico de segurança' }).waitFor();
      await audit(page, 'admin/segurança');
      await page.getByRole('tab', { name: /Mensagens/ }).click();
      await page.getByLabel('Sua resposta', { exact: true }).first().waitFor();
      await audit(page, 'admin/mensagens');
    });

    test('mensagens de erro e confirmação de exclusão', async ({ page }) => {
      await page.goto('/registrar');
      await page.getByRole('button', { name: 'Criar conta' }).click();
      await audit(page, 'registrar com erros');
      await loginOk(page, 'ana', PASS);
      await page.goto('/conta');
      await page.getByRole('button', { name: 'Quero excluir minha conta' }).click();
      await audit(page, 'conta/excluir');
    });
  });
}
