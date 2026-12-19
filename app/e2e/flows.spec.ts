import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { ADMIN_PASS, PASS, collectProblems, login, loginOk, logout, skipCookieNotice } from './support/helpers';

// Fluxos principais da Parte 1 no build "e2e" (API simulada no navegador, mesma CSP).

test.beforeEach(async ({ page }) => {
  await skipCookieNotice(page);
});

test('cadastro → aguardando → admin ativa → pessoa entra', async ({ page }) => {
  const problems = collectProblems(page);
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Registre-se' }).click();
  await expect(page.getByText('Atenção: somente para maiores de 18 anos.')).toBeVisible();
  await page.getByLabel('Nome de usuário', { exact: true }).fill('maria.silva');
  await page.getByLabel('Senha', { exact: true }).fill('minha-senha-boa');
  await page.getByLabel('Repita a senha', { exact: true }).fill('minha-senha-boa');
  const boxes = page.getByRole('checkbox');
  await expect(boxes).toHaveCount(3);
  for (const box of await boxes.all()) {
    await expect(box).not.toBeChecked();
    await box.check();
  }
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page).toHaveURL(/\/aguardando$/);
  await expect(page.getByText('Cadastro aguardando aprovação')).toBeVisible();

  await login(page, 'maria.silva', 'minha-senha-boa');
  await expect(page).toHaveURL(/\/aguardando$/);

  await loginOk(page, 'admin', ADMIN_PASS);
  await page.getByRole('link', { name: 'Painel do administrador' }).click();
  await page.getByRole('button', { name: 'Ativar maria.silva' }).click();
  await expect(page.getByText('A conta "maria.silva" foi ativada.')).toBeVisible();
  await logout(page);

  await loginOk(page, 'maria.silva', 'minha-senha-boa');
  expect(problems).toEqual([]);
});

test('honeypot preenchido: parece sucesso, mas nada é criado', async ({ page }) => {
  await page.goto('/registrar');
  await page.getByLabel('Nome de usuário', { exact: true }).fill('robo.spam');
  await page.getByLabel('Senha', { exact: true }).fill('minha-senha-boa');
  await page.getByLabel('Repita a senha', { exact: true }).fill('minha-senha-boa');
  for (const box of await page.getByRole('checkbox').all()) await box.check();
  await page.locator('input[name="website"]').fill('http://spam', { force: true });
  await page.getByRole('button', { name: 'Criar conta' }).click();
  await expect(page).toHaveURL(/\/aguardando$/);
  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await expect(page.getByRole('list', { name: 'Usuários' })).toBeVisible();
  await expect(page.getByText('robo.spam')).toHaveCount(0);
});

test('senha errada: mensagem simples; 5 erros bloqueiam por 15 minutos', async ({ page }) => {
  await login(page, 'ana', 'senha-errada-000');
  await expect(page.getByRole('alert')).toHaveText(/Usuário ou senha incorretos\./);
  const password = page.getByLabel('Senha', { exact: true });
  for (let i = 0; i < 4; i += 1) {
    await expect(password).toHaveValue(''); // a tela limpa a senha quando a resposta chega
    await password.fill('senha-errada-000');
    await page.getByRole('button', { name: 'Entrar' }).click();
  }
  await expect(page.getByRole('alert')).toContainText('15 minutos');
});

test('contas pendente e desativada não entram', async ({ page }) => {
  await login(page, 'pendente', PASS);
  await expect(page).toHaveURL(/\/aguardando$/);
  await login(page, 'desativado', PASS);
  await expect(page.getByRole('alert')).toContainText('desativada');
  await expect(page).toHaveURL(/\/entrar$/);
});

test('senha provisória do admin → troca obrigatória → app liberado', async ({ page }) => {
  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Gerar senha provisória para ana' }).click();
  await page.getByRole('button', { name: 'Sim, gerar senha' }).click();
  const secret = page.locator('code.secret');
  await expect(secret).toBeVisible();
  const temp = (await secret.textContent())?.trim() ?? '';
  expect(temp.length).toBeGreaterThanOrEqual(12);
  await page.getByRole('button', { name: 'Pronto, já anotei' }).click();
  await expect(page.getByText(temp)).toHaveCount(0);
  await logout(page);

  await login(page, 'ana', temp);
  await expect(page).toHaveURL(/\/trocar-senha$/);
  await page.goto('/conta'); // guarda não deixa sair da troca
  await expect(page).toHaveURL(/\/trocar-senha$/);
  await page.getByLabel('Senha provisória', { exact: true }).fill(temp);
  await page.getByLabel('Senha nova', { exact: true }).fill('minha-senha-nova-1');
  await page.getByLabel('Repita a senha nova', { exact: true }).fill('minha-senha-nova-1');
  await page.getByRole('button', { name: 'Salvar senha nova' }).click();
  await expect(page.getByRole('heading', { name: 'Olá, ana!' })).toBeVisible();
});

test('painel: desativar exige confirmação e destaca falhas na conta admin', async ({ page }) => {
  // Uma falha de verdade (os registros semeados são de exemplo e não contam como alerta).
  await login(page, 'admin', 'senha-errada-de-proposito');
  await expect(page.getByRole('alert')).toBeVisible();
  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Desativar ana' }).click();
  await page.getByRole('button', { name: 'Sim, desativar' }).click();
  await expect(page.getByRole('status')).toContainText('A conta "ana" foi desativada');

  await page.getByRole('tab', { name: /Segurança/ }).click();
  await expect(page.getByText('Atenção: tentativas na conta de administrador')).toBeVisible();
  await expect(page.locator('.audit-item--alert').first()).toContainText('Conta admin');
  await expect(page.locator('.audit-item--sample').first()).toContainText('Exemplo');

  await logout(page);
  await login(page, 'ana', PASS);
  await expect(page.getByRole('alert')).toContainText('desativada');
});

test('QA-05 · admin recusa cadastro pendente e exclui conta; quem foi excluído não entra mais', async ({ page }) => {
  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await page.getByRole('button', { name: 'Recusar cadastro de pendente' }).click();
  await expect(page.getByRole('group', { name: 'Confirmação' })).toContainText('Não dá para desfazer.');
  await page.getByRole('button', { name: 'Sim, recusar e apagar' }).click();
  await expect(page.getByRole('status')).toContainText('O cadastro de "pendente" foi recusado e apagado.');
  await expect(page.getByRole('list', { name: 'Usuários' }).getByText('pendente', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Excluir conta de ana' }).click();
  await page.getByRole('button', { name: 'Sim, excluir para sempre' }).click();
  await expect(page.getByRole('status')).toContainText('A conta "ana" foi excluída');
  await expect(page.getByRole('button', { name: /de admin$/ })).toHaveCount(0);

  await page.getByRole('tab', { name: /Segurança/ }).click();
  await expect(page.getByRole('list', { name: 'Histórico de segurança' }).getByRole('listitem').first()).toContainText('conta excluída', { ignoreCase: true });
  await logout(page);
  await login(page, 'ana', PASS);
  await expect(page.getByRole('alert')).toHaveText(/Usuário ou senha incorretos\./);
});

test('fale com o administrador sem login → admin responde → pessoa vê a resposta', async ({ page }) => {
  await page.goto('/entrar');
  await page.getByRole('link', { name: 'Fale com o administrador' }).click();
  await page.getByRole('textbox', { name: 'Mensagem' }).fill('Esqueci minha senha, podem ajudar?');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(page.getByText('Mensagem enviada')).toBeVisible();

  await loginOk(page, 'ana', PASS);
  await page.goto('/fale-conosco');
  await page.getByRole('textbox', { name: 'Mensagem' }).fill('Quando chegam as listas?');
  await page.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(page.getByText('Mensagem enviada')).toBeVisible();
  await expect(page.getByRole('paragraph').filter({ hasText: 'Quando chegam as listas?' })).toBeVisible();
  await logout(page);

  await loginOk(page, 'admin', ADMIN_PASS);
  await page.goto('/admin');
  await page.getByRole('tab', { name: /Mensagens/ }).click();
  const card = page.getByRole('listitem').filter({ hasText: 'Quando chegam as listas?' });
  await card.getByLabel('Sua resposta', { exact: true }).fill('Na Parte 2, em breve!');
  await card.getByRole('button', { name: 'Enviar resposta' }).click();
  // espera a resposta gravada (o campo some e aparece o selo), não o texto ainda digitado
  await expect(card.getByText('Respondida')).toBeVisible();
  await expect(card.locator('.reply')).toContainText('Na Parte 2, em breve!');
  await logout(page);

  await loginOk(page, 'ana', PASS);
  await page.goto('/fale-conosco');
  await expect(page.getByText('Na Parte 2, em breve!')).toBeVisible();
});

test('minha conta: baixar dados (JSON) e excluir conta', async ({ page }) => {
  await loginOk(page, 'ana', PASS);
  await page.getByRole('link', { name: 'Minha conta' }).first().click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Baixar meus dados' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^equilibrio-merk-meus-dados-\d{4}-\d{2}-\d{2}\.json$/);
  const data = JSON.parse(readFileSync((await download.path()) ?? '', 'utf8'));
  expect(data).toMatchObject({ format: 'equilibrio.merk/export', version: 1, account: { username: 'ana' } });
  expect(JSON.stringify(data)).not.toContain('senha-de-teste');

  await page.getByRole('button', { name: 'Quero excluir minha conta' }).click();
  await page.getByLabel('Sua senha', { exact: true }).fill(PASS);
  await page.getByRole('checkbox', { name: /não pode ser desfeita/ }).check();
  await page.getByRole('button', { name: 'Excluir minha conta para sempre' }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByText('Sua conta foi excluída e os seus dados foram apagados.')).toBeVisible();
  await login(page, 'ana', PASS);
  await expect(page.getByRole('alert')).toHaveText(/Usuário ou senha incorretos\./);
});

test('rotas protegidas e admin só para administrador', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/entrar$/);
  await loginOk(page, 'ana', PASS);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'Painel do administrador' })).toHaveCount(0);
});

test.describe('sem pular o aviso', () => {
  test('aviso de cookies aparece uma vez e some após "Entendi"', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto('/entrar');
    const notice = page.getByRole('region', { name: 'Aviso de cookies' });
    await expect(notice).toContainText('Não usamos rastreadores nem publicidade.');
    await notice.getByRole('button', { name: 'Entendi' }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Entrar' })).toBeVisible();
    await expect(notice).toHaveCount(0);
    await context.close();
  });
});

test('Termos e Política abrem sem login e o link interno funciona', async ({ page }) => {
  await page.goto('/termos');
  await expect(page.getByRole('heading', { name: 'Termos de Uso', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '1. O sistema é gratuito' })).toBeVisible();
  await expect(page.getByText('NOTA PARA O DONO')).toHaveCount(0);
  await page.goto('/politica');
  await expect(page.getByRole('heading', { name: 'Política de Privacidade', level: 1 })).toBeVisible();
});
