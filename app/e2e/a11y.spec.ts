import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ADMIN_PASS, PASS, installFakeSpeech, loginOk, say, skipCookieNotice } from './support/helpers';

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

    test('aviso "Nova versão disponível" e botões de atualização', async ({ page }) => {
      await skipCookieNotice(page);
      await page.route('**/version.json*', (route) => route.fulfill({ contentType: 'application/json', body: '{"version":"99.0.0"}' }));
      await page.goto('/entrar');
      await page.getByRole('alertdialog', { name: 'Nova versão disponível' }).waitFor();
      await audit(page, 'aviso de nova versão');
      await page.getByRole('button', { name: 'Depois' }).click();
      await page.unroute('**/version.json*');
      await page.getByRole('button', { name: 'Verificar atualizações' }).click();
      await page.getByText(/Você já está na versão/).waitFor();
      await audit(page, 'entrada: verificar atualizações');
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

    test('lista por voz: aviso do microfone, "Ouvindo…", resumo editável e Desfazer', async ({ page }) => {
      await skipCookieNotice(page);
      await installFakeSpeech(page);
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByRole('button', { name: 'Falar os itens' }).click();
      await page.getByRole('region', { name: 'Antes de usar a voz' }).waitFor();
      await audit(page, 'voz/aviso');
      await page.getByRole('button', { name: 'Usar a voz' }).click();
      await page.getByText(/^Ouvindo… fale os itens/).waitFor();
      await audit(page, 'voz/ouvindo');
      await say(page, 'dois quilos de arroz, um pacote de café e três leites');
      await page.getByRole('button', { name: 'Parar de ouvir' }).click();
      await page.getByRole('form', { name: 'Confira os itens falados' }).waitFor();
      await audit(page, 'voz/resumo');
      await page.getByRole('form', { name: 'Confira os itens falados' }).getByRole('button', { name: 'Adicionar' }).click();
      await page.getByRole('button', { name: 'Desfazer' }).waitFor();
      await audit(page, 'voz/desfazer');
    });

    test('lista compartilhada: painel do dono com link, aviso e tela de quem recebe o link', async ({ page }) => {
      await skipCookieNotice(page);
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByTestId('shopper-mark').first().waitFor();
      await page.getByRole('button', { name: 'Compartilhar' }).click();
      await page.getByRole('button', { name: 'Gerar outro link' }).click();
      await page.getByRole('button', { name: 'Sim, gerar outro link' }).click();
      const url = await page.getByLabel('Link da lista').inputValue();
      await audit(page, 'lista/compartilhar');
      await page.goto(url);
      await page.getByRole('heading', { name: 'Você recebeu uma lista de compras' }).waitFor();
      await audit(page, 'compartilhada/aviso');
      await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
      await page.getByRole('button', { name: 'Continuar' }).click();
      await page.getByRole('heading', { name: 'Compra do mês', level: 1 }).waitFor();
      await audit(page, 'compartilhada/lista');
      await page.getByRole('button', { name: 'Editar Esponja' }).click();
      await page.getByRole('dialog', { name: 'Editar Esponja' }).waitFor();
      await audit(page, 'compartilhada/editar item');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Sair desta lista' }).click();
      await page.getByRole('button', { name: 'Sim, sair desta lista' }).click();
      await page.getByText('Você saiu desta lista').waitFor();
      await audit(page, 'compartilhada/saiu');
    });

    test('em falta: ações abertas pelo "Mais ações", item em falta e aviso "Item excluído · Desfazer"', async ({ page }) => {
      await skipCookieNotice(page);
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByRole('button', { name: 'Mais ações para Detergente 500 ml' }).click();
      await expect(page.getByRole('button', { name: 'Não tem no mercado' })).toBeFocused();
      await audit(page, 'em falta/ações abertas');
      await page.keyboard.press('Enter');
      await page.getByText('Em falta', { exact: true }).waitFor();
      await audit(page, 'em falta/item em falta');
      await page.getByRole('button', { name: 'Mais ações para Esponja' }).click();
      await page.getByRole('button', { name: /Excluir/ }).click();
      await page.getByTestId('undo-toast').waitFor();
      await audit(page, 'em falta/desfazer');
    });

    test('listas: início, tela da lista (editar item, finalizar), lixeira, histórico e compra', async ({ page }) => {
      await skipCookieNotice(page); // o aviso já é auditado nas telas públicas
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).waitFor();
      await page.getByRole('button', { name: 'Opções da lista Compra do mês' }).click();
      await audit(page, 'início/listas');
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByRole('region', { name: 'Total da compra' }).waitFor();
      await audit(page, 'lista');
      await page.getByRole('button', { name: 'Editar Esponja' }).click();
      await page.getByRole('dialog', { name: 'Editar Esponja' }).waitFor();
      await audit(page, 'lista/editar item');
      await page.getByRole('button', { name: 'Salvar item' }).click();
      await page.getByRole('button', { name: 'Editar Esponja' }).click();
      await page.getByLabel('Preço por unidade (R$)').fill('3,49');
      await page.getByRole('button', { name: 'Salvar item' }).click();
      await page.getByRole('alertdialog', { name: 'Marcar Esponja como pego?' }).waitFor();
      await audit(page, 'lista/marcar como pego?');
      await page.getByRole('button', { name: 'Agora não' }).click();
      await page.getByRole('button', { name: 'Finalizar compra' }).click();
      await page.getByRole('radio', { name: 'Encerrar a lista' }).check();
      await audit(page, 'lista/finalizar');
      await page.getByRole('button', { name: 'Apagar sublista Limpeza' }).click();
      await page.goto('/lixeira');
      await page.getByRole('list', { name: 'Sublistas' }).waitFor();
      await page.getByRole('button', { name: 'Esvaziar lixeira' }).click();
      await audit(page, 'lixeira');
      await page.goto('/historico');
      await page.getByRole('list', { name: 'Compras finalizadas' }).waitFor();
      await audit(page, 'histórico');
      await page.getByRole('list', { name: 'Compras finalizadas' }).getByRole('link').first().click();
      await page.getByRole('list', { name: 'Itens da compra' }).waitFor();
      await audit(page, 'compra');
    });

    test('Parte 3: mercados, comparar, último preço e sugestões', async ({ page }) => {
      await skipCookieNotice(page);
      await loginOk(page, 'ana', PASS);
      await page.goto('/mercados');
      await page.getByRole('list', { name: 'Mercados' }).waitFor();
      await page.getByRole('button', { name: 'Editar Mercado Bom Preço' }).click();
      await audit(page, 'mercados');
      await page.goto('/');
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByText(/último R\$/).first().waitFor();
      await page.getByRole('combobox', { name: 'Adicionar item' }).fill('pa');
      await page.getByRole('listbox').waitFor();
      await page.getByRole('combobox', { name: 'Adicionar item' }).press('ArrowDown');
      await audit(page, 'lista/sugestões');
      await page.getByRole('combobox', { name: 'Adicionar item' }).press('Escape');
      await page.getByRole('button', { name: 'Editar Esponja' }).click();
      await page.getByRole('group', { name: 'Último preço pago' }).waitFor();
      await audit(page, 'lista/editar item com último preço');
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Editar nome, limite e mercado' }).click();
      await page.getByRole('button', { name: 'Finalizar compra' }).click();
      await audit(page, 'lista/último preço + mercado + finalizar');
      await page.getByRole('link', { name: 'Comparar mercados' }).click();
      await page.getByRole('list', { name: 'Mercados comparados' }).waitFor();
      await audit(page, 'comparar mercados');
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
