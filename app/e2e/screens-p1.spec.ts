import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, type Page } from '@playwright/test';
import { ADMIN_PASS, PASS, login, loginOk } from './support/helpers';

// Capturas 390px das telas da Parte 1 (build "e2e", dados simulados) em docs/design/p1/.
const outDir = fileURLToPath(new URL('../../docs/design/p1/', import.meta.url));
mkdirSync(outDir, { recursive: true });

async function shot(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  // Rodapé "sticky": estica a janela até a altura do documento (ver screenshots.spec.ts).
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({ width: 390, height: Math.max(height, 844) });
  await page.screenshot({ path: `${outDir}${name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

test('visitante: entrar (com aviso de cookies), registrar, aguardando, fale conosco, termos', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('region', { name: 'Aviso de cookies' }).waitFor();
  await shot(page, '01-entrar-aviso-cookies');
  await page.getByRole('button', { name: 'Entendi' }).click();
  await page.goto('/registrar');
  await page.getByRole('button', { name: 'Criar conta' }).waitFor();
  await shot(page, '02-registrar');
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await shot(page, '03-registrar-erros');
  await page.goto('/aguardando');
  await shot(page, '04-aguardando-aprovacao');
  await page.goto('/fale-conosco');
  await page.getByRole('button', { name: 'Enviar mensagem' }).waitFor();
  await shot(page, '05-fale-conosco');
  await page.goto('/termos');
  await page.getByRole('heading', { name: 'Termos de Uso', level: 1 }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: `${outDir}06-termos.png`, animations: 'disabled' });
});

test('pessoa: troca obrigatória, início e minha conta', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('equilibrio-merk-aviso-cookies', '1.0'));
  await login(page, 'trocar', PASS);
  await page.getByRole('button', { name: 'Salvar senha nova' }).waitFor();
  await shot(page, '07-troca-obrigatoria');
  await page.getByRole('button', { name: 'Sair' }).click();
  await page.getByLabel('Usuário').waitFor();
  await loginOk(page, 'ana', PASS);
  await shot(page, '08-inicio');
  await page.goto('/conta');
  await page.getByRole('button', { name: 'Quero excluir minha conta' }).click();
  await shot(page, '09-minha-conta-excluir');
});

test('admin: usuários, senha provisória, segurança e mensagens (claro e escuro)', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('equilibrio-merk-aviso-cookies', '1.0'));
  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await page.getByRole('list', { name: 'Usuários' }).waitFor();
  await shot(page, '10-admin-usuarios');
  await page.getByRole('button', { name: 'Gerar senha provisória para ana' }).click();
  await page.getByRole('button', { name: 'Sim, gerar senha' }).click();
  await page.locator('code.secret').waitFor();
  await page.locator('code.secret').scrollIntoViewIfNeeded();
  await shot(page, '11-admin-senha-provisoria');
  await page.getByRole('button', { name: 'Pronto, já anotei' }).click();
  await page.getByRole('tab', { name: /Segurança/ }).click();
  await page.getByRole('list', { name: 'Histórico de segurança' }).waitFor();
  await shot(page, '12-admin-seguranca');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await shot(page, '13-admin-seguranca-escuro');
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.getByRole('tab', { name: /Usuários/ }).click();
  await page.getByRole('button', { name: 'Excluir conta de ana' }).click();
  await page.getByRole('group', { name: 'Confirmação' }).scrollIntoViewIfNeeded();
  await shot(page, '15-admin-excluir-conta');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('button', { name: 'Recusar cadastro de pendente' }).click();
  await shot(page, '16-admin-recusar-cadastro');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await page.getByRole('tab', { name: /Mensagens/ }).click();
  await page.getByLabel('Sua resposta', { exact: true }).first().waitFor();
  await shot(page, '14-admin-mensagens');
});
