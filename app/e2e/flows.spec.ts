import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_PASS, PASS, collectProblems, installFakeSpeech, login, loginOk, logout, say, skipCookieNotice } from './support/helpers';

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

/* ===== Parte 2 — listas ===== */

async function editItem(page: Page, name: string, fields: { quantity?: string; unit?: string; price?: string }) {
  await page.getByRole('button', { name: `Editar ${name}` }).click();
  const form = page.getByRole('form', { name: `Editar o item ${name}` });
  if (fields.unit) await form.getByLabel('Unidade', { exact: true }).selectOption(fields.unit);
  if (fields.quantity) await form.getByLabel('Quantidade', { exact: true }).fill(fields.quantity);
  if (fields.price) await form.getByLabel('Preço por unidade (R$)').fill(fields.price);
  await form.getByRole('button', { name: 'Salvar item' }).click();
  await expect(form).toHaveCount(0);
  // Preço salvo num item não pego: "Marcar como pego?" — estes fluxos não marcam.
  const ask = page.getByRole('alertdialog');
  if (await ask.count()) await ask.getByRole('button', { name: 'Agora não' }).click();
}

async function setLimit(page: Page, value: string) {
  await page.getByRole('button', { name: 'Editar nome, limite e mercado' }).click();
  await page.getByLabel('Limite de gasto (R$)').fill(value);
  await page.getByRole('button', { name: 'Salvar lista' }).click();
}

test('listas: criar → sublista → itens → marcar → limite muda de cor → finalizar (reaproveitar) → histórico → lixeira/restaurar', async ({ page }) => {
  const problems = collectProblems(page);
  await loginOk(page, 'ana', PASS);
  await expect(page.getByRole('heading', { name: 'Minhas listas' })).toBeVisible();

  await page.getByLabel('Nova lista').fill('Churrasco');
  await page.getByRole('button', { name: 'Criar lista' }).click();
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Churrasco/ }).click();
  await expect(page.getByRole('heading', { name: 'Churrasco', level: 1 })).toBeVisible();
  await setLimit(page, '120');

  await page.getByLabel('Nova sublista').fill('Carnes');
  await page.getByRole('button', { name: 'Criar sublista' }).click();
  await expect(page.getByRole('button', { name: 'Carnes', expanded: true })).toBeVisible();

  await page.getByLabel('Adicionar item').fill('Picanha');
  await page.getByLabel('Em qual sublista').selectOption({ label: 'Carnes' });
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await page.getByLabel('Adicionar item').fill('Carvão');
  await page.getByLabel('Em qual sublista').selectOption({ label: 'Sem sublista' });
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();

  await editItem(page, 'Picanha', { unit: 'kg', quantity: '1,2', price: '69,90' });
  await editItem(page, 'Carvão', { price: '25' });
  await expect(page.getByText('1,2 kg × R$ 69,90')).toBeVisible();
  await expect(page.getByTestId('estimate-value')).toHaveText('R$ 108,88');

  const footer = page.getByRole('region', { name: 'Total da compra' });
  await page.getByRole('checkbox', { name: /Carvão/ }).check();
  await expect(page.getByTestId('total-value')).toHaveText('R$ 25,00');
  await expect(footer).toContainText('20% do limite — dentro do limite');
  await expect(footer).toHaveClass(/total-footer--ok/);
  await page.getByRole('checkbox', { name: /Picanha/ }).check();
  await expect(footer).toContainText('90% do limite — perto do limite');
  await expect(footer).toHaveClass(/total-footer--warning/);
  await setLimit(page, '100');
  await expect(footer).toContainText('108% do limite — acima do limite');
  await expect(footer).toHaveClass(/total-footer--over/);

  await page.getByRole('button', { name: 'Finalizar compra' }).click();
  await expect(page.getByRole('radio', { name: 'Reaproveitar a lista' })).toBeChecked();
  await page.getByRole('button', { name: 'Confirmar e finalizar' }).click();
  await expect(page).toHaveURL(/\/compra\?id=/);
  await expect(page.getByRole('article', { name: /Extrato da compra/ })).toContainText('TOTAL R$ 108,88');
  await expect(page.getByRole('list', { name: 'Itens da compra' })).toContainText('Picanha');

  await page.goto('/historico');
  await expect(page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link', { name: /Churrasco/ })).toContainText('R$ 108,88');

  // reaproveitada: itens voltam desmarcados e sem preço
  await page.goto('/');
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Churrasco/ }).click();
  await expect(page.getByRole('checkbox', { name: /Picanha/ })).not.toBeChecked();
  await expect(page.getByText('1,2 kg · sem preço')).toBeVisible();

  await page.getByRole('button', { name: 'Editar Carvão' }).click();
  await page.getByRole('button', { name: 'Apagar item' }).click();
  await expect(page.getByRole('checkbox', { name: /Carvão/ })).toHaveCount(0);
  await page.goto('/lixeira');
  await expect(page.getByRole('list', { name: 'Itens' })).toContainText('Carvão');
  await page.getByRole('button', { name: 'Restaurar Carvão' }).click();
  await expect(page.getByText('"\u2068Carvão\u2069" foi restaurado.')).toBeVisible();
  await page.goto('/');
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Churrasco/ }).click();
  await expect(page.getByRole('checkbox', { name: /Carvão/ })).toBeVisible();
  expect(problems).toEqual([]);
});

test('listas sem internet: alterações ficam na fila, finalizar é bloqueado e tudo é enviado quando a conexão volta', async ({ page, context }) => {
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await expect(page.getByRole('checkbox', { name: /Feijão carioca/ })).toBeVisible();

  await context.setOffline(true);
  await page.getByLabel('Adicionar item').fill('Leite');
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await page.getByRole('checkbox', { name: /Feijão carioca/ }).check();
  // grupos automáticos funcionam sem internet: "Leite" cria "Frios e Laticínios" (+1 alteração)
  await expect(page.getByText('Sem internet — 3 alterações aguardando envio')).toBeVisible();

  await page.getByRole('button', { name: 'Finalizar compra' }).click();
  await expect(page.getByText('Para finalizar a compra é preciso estar com internet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar e finalizar' })).toBeDisabled();
  await page.getByRole('button', { name: 'Cancelar' }).click();

  // sair com fila pendente: avisa antes
  await page.getByRole('link', { name: 'Voltar' }).click();
  await page.getByRole('button', { name: 'Sair' }).click();
  await expect(page.getByText(/Há 3 alterações das suas listas que ainda não foram enviadas/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).click();

  await context.setOffline(false);
  await expect(page.getByText(/Sem internet/)).toHaveCount(0);
  await expect(page.getByText(/aguardando envio|Salvando/)).toHaveCount(0);
  await page.reload();
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await expect(page.getByRole('checkbox', { name: /Leite/ })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Feijão carioca/ })).toBeChecked();
});

/* ===== Parte 3 — mercados, último preço, comparar e sugestões ===== */

test('mercados: último preço na lista → comparar mercados → "Usar" → sugestão → finalizar em outro mercado → Meus mercados', async ({ page }) => {
  const problems = collectProblems(page);
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  await expect(page.getByTestId('list-market')).toContainText('Mercado Bom Preço');
  // Esponja não tem preço: a linha mostra o último pago no mercado da lista; a estimativa avisa.
  await expect(page.getByText(/sem preço · último R\$ 3,99 \/ pacote/)).toBeVisible();
  await expect(page.getByTestId('estimate-note')).toHaveText(/inclui 1 preço do histórico/);

  // Comparar: os dois mercados têm todos os itens; o Atacadão é o mais barato.
  await page.getByRole('link', { name: 'Comparar mercados' }).click();
  await expect(page).toHaveURL(/\/listas\/[^/]+\/comparar$/);
  const ranking = page.getByRole('list', { name: 'Mercados comparados' }).getByRole('listitem');
  await expect(ranking.first()).toContainText('Atacadão da Vila');
  await expect(ranking.first()).toContainText('7 de 7 itens');
  await expect(ranking.first()).toContainText('R$ 113,07');
  await expect(ranking.first()).toContainText('Mais barato');
  await expect(ranking.nth(1)).toContainText('R$ 118,61');
  await expect(ranking.nth(2)).toContainText('Hortifrúti São José');
  await expect(ranking.nth(2)).not.toContainText('Mais barato');
  await expect(page.getByText(/confira no caixa/)).toBeVisible();
  await page.getByRole('link', { name: 'Voltar para a lista' }).click();

  // "Usar" o último preço no editor (nunca preenchido sozinho).
  await page.getByRole('button', { name: 'Editar Esponja' }).click();
  const editor = page.getByRole('form', { name: 'Editar o item Esponja' });
  await expect(editor.getByLabel('Preço por unidade (R$)')).toHaveValue('');
  await expect(editor.getByRole('group', { name: 'Último preço pago' })).toContainText('Mercado Bom Preço');
  await editor.getByRole('button', { name: /Usar o último preço/ }).click();
  await expect(editor.getByLabel('Preço por unidade (R$)')).toHaveValue('3,99');
  await editor.getByRole('button', { name: 'Salvar item' }).click();
  await page.getByRole('alertdialog', { name: 'Marcar Esponja como pego?' }).getByRole('button', { name: 'Agora não' }).click();
  await expect(page.getByTestId('estimate-note')).toHaveCount(0);

  // Sugestão: "toma" → Tomate (kg), escolhido pelo teclado.
  const name = page.getByRole('combobox', { name: 'Adicionar item' });
  await name.fill('toma');
  await expect(page.getByRole('listbox', { name: 'Sugestões de itens já comprados' })).toBeVisible();
  await name.press('ArrowDown');
  await name.press('Enter');
  await expect(name).toHaveValue('Tomate');
  await expect(page.getByRole('form', { name: 'Novo item' }).getByLabel('Unidade')).toHaveValue('kg');
  await name.press('Enter');
  await expect(page.getByRole('checkbox', { name: /Tomate/ })).toBeVisible();

  // Finalizar confirmando outro mercado (só nesta compra).
  await page.getByRole('checkbox', { name: /Esponja/ }).check();
  await page.getByRole('button', { name: 'Finalizar compra' }).click();
  await expect(page.getByLabel('Mercado desta compra')).toHaveValue(/34000000-0000-4000-8000-000000000001/);
  await page.getByLabel('Mercado desta compra').selectOption({ label: 'Atacadão da Vila' });
  await page.getByRole('button', { name: 'Confirmar e finalizar' }).click();
  await expect(page.getByRole('article', { name: /Extrato da compra/ })).toContainText('Mercado: Atacadão da Vila');

  // Meus mercados: cadastrar um novo.
  await page.goto('/mercados');
  await page.getByLabel('Nome do mercado').fill('Feira livre');
  await page.getByRole('button', { name: 'Cadastrar mercado' }).click();
  await expect(page.getByRole('list', { name: 'Mercados' })).toContainText('Feira livre');
  await expect(page.getByText('4 de 30')).toBeVisible();
  expect(problems).toEqual([]);
});

test('lista compartilhada: dono gera → comprador abre e marca → dono vê a marca → dono cancela → comprador vê "não vale mais"', async ({ page, context }) => {
  const problems = collectProblems(page);
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Feira de sábado/ }).click();
  await expect(page.getByTestId('share-status')).toHaveText('Esta lista ainda não tem link.');
  await page.getByRole('button', { name: 'Compartilhar' }).click();
  const panel = page.getByRole('region', { name: 'Compartilhar a lista' });
  await expect(panel.getByText('Quem tiver o link pode ver e alterar esta lista')).toBeVisible();
  await panel.getByRole('button', { name: 'Gerar link' }).click();
  const url = await panel.getByLabel('Link da lista').inputValue();
  expect(url).toMatch(/\/compartilhada#c=[A-Za-z0-9_-]{43}$/);
  await expect(page.getByTestId('share-status')).toContainText('Link ativo');

  // Quem recebe o link: outra aba, sem login (o fragmento sai da barra na hora).
  const buyer = await context.newPage();
  const buyerProblems = collectProblems(buyer);
  await skipCookieNotice(buyer);
  await buyer.goto(url);
  await expect(buyer.getByRole('heading', { name: 'Você recebeu uma lista de compras' })).toBeVisible();
  await expect(buyer).toHaveURL(/\/compartilhada$/);
  await buyer.getByLabel('Apelido (opcional)').fill('Joana');
  await buyer.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
  await buyer.getByRole('button', { name: 'Continuar' }).click();
  await expect(buyer.getByRole('heading', { name: 'Feira de sábado', level: 1 })).toBeVisible();
  await expect(buyer.getByText(/avise quem enviou a lista para finalizar a compra/)).toBeVisible();
  await expect(buyer.getByRole('button', { name: 'Finalizar compra' })).toHaveCount(0);
  await buyer.getByRole('checkbox', { name: /Tomate/ }).check();
  await expect(buyer.getByText(/Salvando/)).toHaveCount(0);

  // O dono vê a marca (busca a cada 10 s com o link ativo) e o aparelho com o apelido.
  await expect(page.getByTestId('shopper-mark')).toHaveText('alterado por Joana', { timeout: 15_000 });
  await expect(page.getByRole('checkbox', { name: /Tomate/ })).toBeChecked();
  await expect(panel.getByText('Aparelhos que abriram (1 de 5)')).toBeVisible();
  await expect(panel.getByRole('listitem')).toContainText('Joana');

  // O dono cancela: o comprador perde o acesso na próxima leitura (10 s).
  await panel.getByRole('button', { name: 'Cancelar link' }).click();
  await panel.getByRole('button', { name: 'Sim, cancelar o link' }).click();
  await expect(page.getByTestId('share-status')).toContainText('cancelado');
  await expect(buyer.getByText('Este link não vale mais')).toBeVisible({ timeout: 15_000 });
  await expect(buyer.getByText(/O link foi cancelado ou expirou/)).toBeVisible();
  expect(await buyer.evaluate(() => localStorage.getItem('equilibrio-merk-shared-session'))).toBeNull();
  expect(problems).toEqual([]);
  expect(buyerProblems).toEqual([]);
});

test('lista por voz (simulada): aviso → falar → resumo → adicionar → aparece na lista → Desfazer, no dono e em quem recebeu o link', async ({ page, context }) => {
  const problems = collectProblems(page);
  await installFakeSpeech(page);
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Feira de sábado/ }).click();
  const form = page.getByRole('form', { name: 'Novo item' });
  await form.getByRole('button', { name: 'Falar os itens' }).click();
  const notice = page.getByRole('region', { name: 'Antes de usar a voz' });
  await expect(notice).toContainText('Nós não gravamos o áudio');
  await notice.getByRole('button', { name: 'Usar a voz' }).click();
  await expect(page.getByText(/^Ouvindo… fale os itens/)).toBeVisible();
  await say(page, 'dois quilos de tomate, uma dúzia de bananas e três limões');
  await form.getByRole('button', { name: 'Parar de ouvir' }).click();
  const review = page.getByRole('form', { name: 'Confira os itens falados' });
  await expect(page.getByText(/^Entendi: Tomate 2 kg · Bananas 1 dúzia · Limões 3 un\./)).toBeVisible();
  await review.getByRole('button', { name: 'Adicionar' }).click();
  // Tomate já estava (1,2 kg, não marcado): soma; o resto entra.
  await expect(page.getByText('3 itens adicionados (1 somado a um item que já estava na lista).')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Limões/ })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Banana/ })).toHaveCount(2); // a "Banana" de antes e as "Bananas" faladas
  await expect(page.getByText(/^3,2 kg ×/)).toBeVisible();
  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByRole('checkbox', { name: /Limões/ })).toHaveCount(0);
  await expect(page.getByText(/^1,2 kg ×/)).toBeVisible();

  // Quem recebeu o link: mesma voz, aviso próprio da sessão.
  await page.getByRole('button', { name: 'Compartilhar' }).click();
  await page.getByRole('region', { name: 'Compartilhar a lista' }).getByRole('button', { name: 'Gerar link' }).click();
  const url = await page.getByLabel('Link da lista').inputValue();
  const buyer = await context.newPage();
  const buyerProblems = collectProblems(buyer);
  await skipCookieNotice(buyer);
  await installFakeSpeech(buyer);
  await buyer.goto(url);
  await buyer.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
  await buyer.getByRole('button', { name: 'Continuar' }).click();
  await expect(buyer.getByRole('heading', { name: 'Feira de sábado', level: 1 })).toBeVisible();
  await buyer.getByRole('form', { name: 'Novo item' }).getByRole('button', { name: 'Falar os itens' }).click();
  await buyer.getByRole('region', { name: 'Antes de usar a voz' }).getByRole('button', { name: 'Usar a voz' }).click();
  await say(buyer, 'meio quilo de queijo');
  await buyer.getByRole('button', { name: 'Parar de ouvir' }).click();
  await buyer.getByRole('form', { name: 'Confira os itens falados' }).getByRole('button', { name: 'Adicionar' }).click();
  await expect(buyer.getByRole('checkbox', { name: /Queijo/ })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Queijo/ })).toBeVisible({ timeout: 15_000 }); // o dono vê (10 s)
  await buyer.getByRole('button', { name: 'Desfazer' }).click();
  await expect(buyer.getByRole('checkbox', { name: /Queijo/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Queijo/ })).toHaveCount(0, { timeout: 15_000 });
  expect(problems).toEqual([]);
  expect(buyerProblems).toEqual([]);
});

/* ===== Compra no mercado: editar o item no celular ===== */

test('no mercado (360×640): editor cabe na tela, foco no preço, "Marcar como pego?" e pegos no fim', async ({ page }) => {
  const problems = collectProblems(page);
  await skipCookieNotice(page);
  await page.setViewportSize({ width: 360, height: 640 });
  await loginOk(page, 'ana', PASS);
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  const limpeza = page.getByRole('region', { name: 'Sublista Limpeza' });
  const names = () => limpeza.locator('.item__name bdi').allTextContents();
  expect(await names()).toEqual(['Detergente 500 ml', 'Esponja', 'Sabão líquido 3 L']);

  // a barra fixa do total fica no fim da tela: traz a linha para o meio antes de tocar
  const edit = page.getByRole('button', { name: 'Editar Esponja' });
  await edit.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Editar Esponja' });
  const price = dialog.getByLabel('Preço por unidade (R$)');
  await expect(price).toBeFocused();
  await expect(price).toHaveAttribute('inputmode', 'decimal');
  // Botões de ação sempre visíveis: inteiros dentro da janela, mesmo com o formulário rolável.
  const save = dialog.getByRole('button', { name: 'Salvar item' });
  const remove = dialog.getByRole('button', { name: 'Apagar item' });
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(remove).toBeInViewport({ ratio: 1 });
  const box = await dialog.boundingBox();
  expect(box && box.y >= 0 && box.y + box.height <= 640).toBe(true);
  // Campo em foco no topo do formulário continua visível, e os botões também.
  await dialog.getByLabel('Nome').focus();
  await expect(dialog.getByLabel('Nome')).toBeInViewport();
  await expect(save).toBeInViewport({ ratio: 1 });

  // Teclado aberto: a área visível encolhe (simulado) e a folha acompanha.
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(save).toBeInViewport({ ratio: 1 });
  await price.focus();
  await expect(price).toBeInViewport();

  await price.fill('3,49');
  await save.click();
  const ask = page.getByRole('alertdialog', { name: 'Marcar Esponja como pego?' });
  await expect(ask.getByRole('button', { name: 'Sim, marcar' })).toBeFocused();
  await ask.getByRole('button', { name: 'Sim, marcar' }).click();
  await expect(ask).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Esponja/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Esponja/ })).toBeFocused();
  // pegos no fim, na ordem original
  await expect.poll(names).toEqual(['Detergente 500 ml', 'Sabão líquido 3 L', 'Esponja']);
  await expect(page.getByText(/Esponja.*marcado como pego; foi para o fim da lista\./)).toBeAttached();
  expect(problems).toEqual([]);
});

test('extrato de compra antiga (simulado): histórico → "Ver extrato" → cupom → compartilhar PNG + texto → alternativas sem Web Share', async ({ page, context }) => {
  const problems = collectProblems(page);
  // Web Share falso que aceita arquivos e guarda o que recebeu (o PNG é o de verdade, do canvas).
  await page.addInitScript(() => {
    const w = window as unknown as { __shared?: unknown[] };
    w.__shared = [];
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (data?: ShareData) => !!data });
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (data: ShareData) => {
        const files = await Promise.all(
          (data.files ?? []).map(async (f) => ({ name: f.name, type: f.type, size: f.size, head: Array.from(new Uint8Array(await f.slice(0, 4).arrayBuffer())) })),
        );
        w.__shared?.push({ title: data.title, text: data.text, files });
      },
    });
  });
  await loginOk(page, 'ana', PASS);
  await page.goto('/historico');
  const old = page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link', { name: /Feira de sábado/ });
  await expect(old).toContainText('Ver extrato');
  await old.click();

  const receipt = page.getByRole('article', { name: 'Extrato da compra · equilibrio.merk' });
  await expect(receipt).toContainText('Mercado: Hortifrúti São José');
  await expect(receipt).toContainText('Data: 12/12/2026 06:15');
  await expect(receipt.getByRole('list', { name: 'Itens da compra' })).toContainText('Tomate 1,5 kg × R$ 7,99 R$ 11,99');
  await expect(receipt).toContainText('TOTAL R$ 28,89');
  await expect(receipt).toContainText('Itens 3 itens');
  await expect(receipt).toContainText('Obrigado pela preferência!');
  // Papel claro também é o que se vê: fundo creme e fonte monoespaçada.
  const paper = receipt.locator('.receipt__paper');
  await expect(paper).toHaveCSS('background-color', 'rgb(255, 253, 245)');
  expect(await paper.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/monospace/);
  expect((await receipt.boundingBox())?.width).toBeLessThanOrEqual(380);

  await page.getByRole('button', { name: 'Compartilhar extrato' }).click();
  await expect(page.getByText('Extrato compartilhado.')).toBeVisible();
  const [shared] = (await page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared)) as {
    title: string;
    text: string;
    files: { name: string; type: string; size: number; head: number[] }[];
  }[];
  expect(shared?.title).toBe('Extrato · Feira de sábado');
  expect(shared?.text).toContain('TOTAL                   R$ 28,89');
  expect(shared?.files).toHaveLength(1);
  expect(shared?.files[0]).toMatchObject({ name: 'extrato-2026-12-12.png', type: 'image/png', head: [137, 80, 78, 71] });
  expect(shared?.files[0]?.size).toBeGreaterThan(2000);

  // Sem Web Share (computador): "Copiar texto" e "Enviar pelo WhatsApp".
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.addInitScript(() => {
    for (const target of [navigator, Navigator.prototype] as unknown as Record<string, unknown>[]) {
      delete target.share;
      delete target.canShare;
    }
  });
  await page.reload();
  const plain = page;
  await plain.getByRole('article', { name: /Extrato da compra/ }).waitFor();
  await expect(plain.getByRole('button', { name: 'Compartilhar extrato' })).toHaveCount(0);
  await plain.getByRole('button', { name: 'Copiar texto' }).click();
  await expect(plain.getByText('Copiado para a área de transferência.')).toBeVisible();
  // A área de transferência do Windows devolve \r\n; o app copia com \n.
  const copied = (await plain.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, '\n');
  expect(copied).toContain('equilibrio.merk');
  expect(copied).toContain('TOTAL                   R$ 28,89');
  const wa = plain.getByRole('link', { name: 'Enviar pelo WhatsApp (abre em nova aba)' });
  expect(decodeURIComponent((await wa.getAttribute('href'))?.replace('https://wa.me/?text=', '') ?? '')).toBe('```\n' + copied + '\n```');
  expect(problems).toEqual([]);
});

/* ===== Grupos automáticos ===== */

test('grupos automáticos: "sabão em pó" e "pão" numa lista vazia criam Limpeza e Padaria; Trocar; desligar', async ({ page }) => {
  const problems = collectProblems(page);
  await skipCookieNotice(page);
  await loginOk(page, 'ana', PASS);
  await page.getByLabel('Nova lista').fill('Feira da semana');
  await page.getByRole('button', { name: 'Criar lista' }).click();
  await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Feira da semana/ }).click();
  await expect(page.getByRole('heading', { name: 'Feira da semana', level: 1 })).toBeVisible();

  const field = page.getByRole('combobox', { name: 'Adicionar item' });
  await field.fill('sabão em pó');
  await page.getByRole('button', { name: 'Adicionar' }).click();
  await expect(page.locator('.group-toast')).toContainText('Adicionado em Limpeza');
  await field.fill('pão');
  await page.getByRole('button', { name: 'Adicionar' }).click();
  await expect(page.locator('.group-toast')).toContainText('Adicionado em Padaria');

  const limpeza = page.getByRole('region', { name: 'Sublista Limpeza' });
  const padaria = page.getByRole('region', { name: 'Sublista Padaria' });
  await expect(limpeza.getByRole('checkbox', { name: /sabão em pó/ })).toBeVisible();
  await expect(padaria.getByRole('checkbox', { name: /pão/ })).toBeVisible();

  // Trocar: "pão" vai para Limpeza (só para testar) e a Padaria criada para ele sai
  await page.getByRole('button', { name: 'Trocar a sublista de pão' }).click();
  await page.getByLabel('Mover pão para').selectOption({ label: 'Limpeza' });
  await page.getByRole('button', { name: 'Mover', exact: true }).click();
  await expect(padaria).toHaveCount(0);
  await expect(limpeza.getByRole('checkbox', { name: /pão/ })).toBeVisible();

  // aprendeu (modo simulado = memória no localStorage): "pães" (singular "pão") vai para Limpeza
  await field.fill('pães');
  await page.getByRole('button', { name: 'Adicionar' }).click();
  await expect(page.locator('.group-toast')).toContainText('Adicionado em Limpeza');

  // desligado: volta a ficar sem sublista e nada de aviso
  await page.getByRole('checkbox', { name: /Agrupar automaticamente/ }).uncheck();
  await field.fill('banana');
  await page.getByRole('button', { name: 'Adicionar' }).click();
  await expect(page.getByRole('region', { name: 'Sublista Hortifrúti' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /banana/ })).toBeVisible();
  expect(problems).toEqual([]);
});

/** Arrasta o dedo de verdade (toque do Chromium): da direita para a esquerda, na altura da linha. */
async function swipeLeft(page: Page, row: ReturnType<Page['locator']>, fraction = 0.6) {
  // em 360×640 a barra do total ocupa a metade de baixo: a linha vai para logo abaixo do cabeçalho
  await row.evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
    window.scrollBy(0, -100);
  });
  // espera a linha terminar de deslizar (abrir/fechar tem uma transição curta)
  await expect.poll(() => row.locator('.swipe-row__content').evaluate((el) => el.getAnimations().length)).toBe(0);
  const box = await row.boundingBox();
  if (!box) throw new Error('linha fora da tela');
  const cdp = await page.context().newCDPSession(page);
  const y = box.y + box.height / 2;
  const from = box.x + box.width - 20;
  const to = from - box.width * fraction;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + ((to - from) * i) / 8, y }] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
  // um dedo de verdade não arrasta duas vezes no mesmo instante: deixa o gesto anterior terminar
  await page.waitForTimeout(250);
}

test.describe('em falta (360×640)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await loginOk(page, 'ana', PASS);
    await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
  });

  test('arrastar para a esquerda → "Não tem no mercado": vai para o fim, "Em falta", fora do total; "Tem sim" desfaz', async ({ page }) => {
    const problems = collectProblems(page);
    const limpeza = page.getByRole('region', { name: 'Sublista Limpeza' });
    const names = () => limpeza.locator('.item__name bdi').allTextContents();
    const meta = limpeza.locator('.sublist__meta');
    await expect(meta).toContainText('1 de 3 no carrinho');
    const before = await meta.locator('strong').textContent();
    const row = page.locator('li.swipe-row', { has: page.getByRole('checkbox', { name: /Detergente/ }) });

    // pouco arraste: volta
    await swipeLeft(page, row, 0.15);
    await expect(row).not.toHaveClass(/swipe-row--open/);
    await swipeLeft(page, row);
    await expect(row).toHaveClass(/swipe-row--open/);
    const missingButton = row.getByRole('button', { name: 'Não tem no mercado' });
    await expect(missingButton).toBeInViewport({ ratio: 1 });
    await expect(row.getByRole('button', { name: /Excluir/ })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('checkbox', { name: /Detergente/ })).not.toBeChecked(); // arrastar não marca
    await missingButton.click();

    await expect.poll(names).toEqual(['Esponja', 'Sabão líquido 3 L', 'Detergente 500 ml']);
    await expect(row.getByText('Em falta', { exact: true })).toBeVisible();
    await expect(row.locator('.item__name bdi')).toHaveCSS('text-decoration-line', 'line-through');
    await expect(meta).toContainText('1 de 3 no carrinho · 1 em falta');
    // Detergente: 5 × R$ 2,49 = R$ 12,45 sai da estimativa da sublista
    const cents = (s: string | null) => Number((s ?? '').replace(/\D/g, ''));
    await expect.poll(async () => cents(before) - cents(await meta.locator('strong').textContent())).toBe(1245);
    await expect(page.getByText(/Detergente.*marcado como não tem no mercado/)).toBeAttached();

    await swipeLeft(page, row);
    await row.getByRole('button', { name: 'Tem sim' }).click();
    await expect(row.getByText('Em falta', { exact: true })).toHaveCount(0);
    await expect.poll(names).toEqual(['Detergente 500 ml', 'Esponja', 'Sabão líquido 3 L']);
    expect(problems).toEqual([]);
  });

  test('arrastar → Excluir sem confirmar → "Item excluído · Desfazer" traz de volta; tocar fora fecha', async ({ page }) => {
    const problems = collectProblems(page);
    const row = page.locator('li.swipe-row', { has: page.getByRole('checkbox', { name: /Esponja/ }) });
    await swipeLeft(page, row);
    await expect(row).toHaveClass(/swipe-row--open/);
    // tocar fora fecha
    await page.getByRole('heading', { name: 'Compra do mês', level: 1 }).click();
    await expect(row).not.toHaveClass(/swipe-row--open/);

    await swipeLeft(page, row);
    await row.getByRole('button', { name: /Excluir/ }).click();
    await expect(page.getByRole('checkbox', { name: /Esponja/ })).toHaveCount(0);
    const toast = page.getByTestId('undo-toast');
    await expect(toast).toBeInViewport({ ratio: 1 });
    await expect(toast).toContainText('Item excluído');
    await toast.getByRole('button', { name: 'Desfazer a exclusão de Esponja' }).click();
    await expect(page.getByRole('checkbox', { name: /Esponja/ })).toBeVisible();
    await expect(toast).toHaveCount(0);

    // de novo, e deixa o aviso sumir: vai para a lixeira
    await swipeLeft(page, page.locator('li.swipe-row', { has: page.getByRole('checkbox', { name: /Esponja/ }) }));
    await page.getByRole('button', { name: /Excluir/ }).click();
    await expect(toast).toHaveCount(0, { timeout: 8000 });
    await page.goto('/lixeira');
    await expect(page.getByText('Esponja')).toBeVisible();
    expect(problems).toEqual([]);
  });
});
