import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { listPath, PATHS, purchasePath } from '../../lib/access';
import type { ListOp, ListsSnapshot } from '../../lib/api-types';
import { applyOps, emptySnapshot } from '../../lib/lists/ops';
import { interpretRpc } from '../../lib/lists/backend';
import { QUEUE_KEY } from '../../lib/lists/store';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

const id = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(2);

function snapshot(ops: ListOp[]): ListsSnapshot {
  return applyOps(emptySnapshot(), ops, { now: '2026-12-19T12:00:00.000Z' });
}

const sample = () =>
  snapshot([
    { op: 'list.create', id: L, name: 'Mercado', limitCents: 1000 },
    { op: 'section.create', id: S, listId: L, name: 'Limpeza' },
    { op: 'item.create', id: id(3), listId: L, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 500 },
    { op: 'item.create', id: id(4), listId: L, sectionId: S, name: 'Sabão', quantity: 2, unit: 'un', priceCents: 200 },
  ]);

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

afterEach(() => setOnline(true));

describe('Minhas listas (início)', () => {
  it('mostra as listas com resumo e cria uma nova', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(PATHS.home, { profile: ANA, lists });
    const list = await screen.findByRole('list', { name: 'Minhas listas' });
    expect(within(list).getByRole('link', { name: /Mercado/ })).toHaveTextContent('2 itens · 0 no carrinho · limite R$ 10,00');
    expect(screen.queryByText('Suas listas chegam em breve')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    expect(screen.getByText(/Dê um nome para a lista/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    expect(await within(list).findByRole('link', { name: /Feira/ })).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.lists.map((l) => l.name)).toEqual(['Mercado', 'Feira']));
    expect(screen.getByText('2 de 50')).toBeInTheDocument();
  });

  it('renomeia, define limite e apaga (vai para a lixeira)', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(PATHS.home, { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Opções da lista Mercado' }));
    const name = screen.getByLabelText('Nome da lista');
    await userEvent.clear(name);
    await userEvent.type(name, 'Mercado do mês');
    const limit = screen.getByLabelText(/Limite de gasto/);
    await userEvent.clear(limit);
    await userEvent.type(limit, '300');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar lista' }));
    await waitFor(() => expect(lists.snapshot.lists[0]).toMatchObject({ name: 'Mercado do mês', limitCents: 30000 }));

    await userEvent.click(screen.getByRole('button', { name: 'Opções da lista Mercado do mês' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apagar lista' }));
    expect(await screen.findByText(/foi para a lixeira/)).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.lists[0]?.deletedAt).not.toBeNull());
  });

  it('sem internet: mostra quantas alterações aguardam envio', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    lists.offline = true;
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    expect(await screen.findByText('Sem internet — 1 alteração aguardando envio')).toBeInTheDocument();
  });

  it('sair com alterações pendentes avisa antes e depois apaga cache e fila', async () => {
    const lists = new FakeListsBackend(sample());
    const { backend } = renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    lists.offline = true;
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    await screen.findByText(/aguardando envio/);
    await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
    // sem servidor: tenta enviar, não consegue e então pede confirmação (QA-29)
    expect(await screen.findByText(/Há 1 alteração das suas listas que ainda não foi enviada\. Se sair/)).toBeInTheDocument();
    expect(backend.signOutCalls).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Sair mesmo assim' }));
    await waitFor(() => expect(backend.signOutCalls).toBe(1));
    expect(localStorage.getItem(QUEUE_KEY)).toBeNull();
  });

  it('QA-29 · "Sair" envia antes: mostra "Enviando…" e sai sem perguntar quando tudo foi enviado', async () => {
    const lists = new FakeListsBackend(sample());
    let release: () => void = () => {};
    const real = lists.send.bind(lists);
    const { backend } = renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    lists.send = (ops) => new Promise((resolve) => (release = () => void real(ops).then(resolve)));
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
    expect(await screen.findByRole('button', { name: 'Enviando…' })).toBeDisabled();
    release();
    await waitFor(() => expect(backend.signOutCalls).toBe(1));
    expect(lists.snapshot.lists.map((l) => l.name)).toContain('Feira');
    expect(screen.queryByText(/Sair mesmo assim/)).toBeNull();
  });

  it('QA-29 · sem internet: a confirmação diz "(sem internet)"', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    lists.offline = true;
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
      await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
      await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
      expect(await screen.findByText(/ainda não foi enviada \(sem internet\)/)).toBeInTheDocument();
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    }
  });

  it('QA-29 · na espera do rate_limited não força o envio: confirma direto', async () => {
    const lists = new FakeListsBackend(sample());
    let calls = 0;
    lists.send = async () => {
      calls += 1;
      return interpretRpc({ ok: false, error: { code: 'rate_limited', message: 'x', opIndex: null } }, null, 200);
    };
    const { backend } = renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    await waitFor(() => expect(calls).toBe(1), { timeout: 2_000 }); // o envio agrupado bateu no limite
    await userEvent.click(screen.getByRole('button', { name: 'Sair' }));
    expect(await screen.findByText(/ainda não foi enviada\. Se sair/)).toBeInTheDocument();
    expect(calls).toBe(1);
    expect(backend.signOutCalls).toBe(0);
  });

  it('"Sair da conta" em Minha conta também avisa das alterações pendentes', async () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: ANA.username, data: [{ op: 'list.create', id: id(70), name: 'X' }] }));
    const lists = new FakeListsBackend(sample());
    lists.offline = true;
    const { backend } = renderApp(PATHS.account, { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Sair da conta' }));
    expect(await screen.findByText(/ainda não foi enviada/)).toBeInTheDocument();
    expect(backend.signOutCalls).toBe(0);
  });

  it('QA-17 · 401 sem renovação possível: volta para a entrada guardando a fila e avisando', async () => {
    const lists = Object.assign(new FakeListsBackend(sample()), { refreshAuth: async () => 'ended' as const });
    lists.send = async () => ({ kind: 'auth' });
    const { backend } = renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    await waitFor(() => expect(backend.signOutCalls).toBe(1));
    expect(await screen.findByText(/Sua sessão terminou.*1 alteração das suas listas ainda não foi enviada/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '{}').data).toHaveLength(1);
  });

  it('QA-17 · depois de 10 falhas seguidas mostra que as alterações continuam guardadas', async () => {
    const lists = new FakeListsBackend(sample());
    lists.send = async () => ({ kind: 'retry', code: 'internal', message: '' });
    renderApp(PATHS.home, { profile: ANA, lists });
    await screen.findByRole('list', { name: 'Minhas listas' });
    await userEvent.type(screen.getByLabelText('Nova lista'), 'Feira');
    await userEvent.click(screen.getByRole('button', { name: 'Criar lista' }));
    for (let n = 0; n < 10; n += 1) {
      await act(async () => {
        window.dispatchEvent(new Event('online')); // cada volta da conexão tenta de novo na hora
        await new Promise((r) => setTimeout(r, 0));
      });
    }
    expect(await screen.findByText(/Não foi possível enviar 1 alteração. Ela continua guardada neste aparelho./)).toBeInTheDocument();
    expect(screen.queryByText(/foi desfeita/)).toBeNull();
  });
});

describe('Tela da lista', () => {
  it('adiciona item rápido, marca e o total/limite mudam (texto além da cor)', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(listPath(L), { profile: ANA, lists });
    expect(await screen.findByRole('heading', { name: 'Mercado', level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('total-value')).toHaveTextContent('R$ 0,00');
    expect(screen.getByTestId('estimate-value')).toHaveTextContent('R$ 9,00');

    await userEvent.type(screen.getByLabelText('Adicionar item'), 'Feijão');
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    expect(await screen.findByText('Feijão')).toBeInTheDocument();
    expect(screen.getByLabelText('Adicionar item')).toHaveValue('');

    await userEvent.click(screen.getByRole('checkbox', { name: /Arroz/ }));
    expect(screen.getByTestId('total-value')).toHaveTextContent('R$ 5,00');
    expect(screen.getByText('50% do limite — dentro do limite')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: /Sabão/ }));
    expect(screen.getByText('90% do limite — perto do limite')).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.items.filter((i) => i.checked)).toHaveLength(2));
  });

  describe('Adicionar item com quantidade e unidade', () => {
    const quickAdd = () => within(screen.getByRole('form', { name: 'Novo item' }));
    const created = (lists: FakeListsBackend) =>
      lists.sent.flat().filter((op): op is Extract<ListOp, { op: 'item.create' }> => op.op === 'item.create');

    it('2 un: manda a quantidade escolhida; depois o nome limpa, a quantidade volta a 1 e o foco volta ao nome', async () => {
      const lists = new FakeListsBackend(sample());
      renderApp(listPath(L), { profile: ANA, lists });
      await screen.findByRole('heading', { name: 'Mercado', level: 1 });
      const form = quickAdd();
      expect(form.getByLabelText('Quantidade')).toHaveValue('1');
      expect(form.getByLabelText('Quantidade')).toHaveAttribute('inputmode', 'decimal');
      expect(form.getByLabelText('Unidade')).toHaveValue('un');

      await userEvent.clear(form.getByLabelText('Quantidade'));
      await userEvent.type(form.getByLabelText('Quantidade'), '2');
      await userEvent.type(form.getByLabelText('Adicionar item'), 'Leite{Enter}'); // Enter no nome adiciona
      expect(await screen.findByText('Leite')).toBeInTheDocument();
      expect(form.getByLabelText('Adicionar item')).toHaveValue('');
      expect(form.getByLabelText('Adicionar item')).toHaveFocus();
      expect(form.getByLabelText('Quantidade')).toHaveValue('1');
      expect(form.getByLabelText('Unidade')).toHaveValue('un');
      await waitFor(() => expect(created(lists)).toHaveLength(1));
      expect(created(lists)[0]).toMatchObject({ name: 'Leite', quantity: 2, unit: 'un' });
      expect(lists.snapshot.items.find((i) => i.name === 'Leite')).toMatchObject({ quantity: 2, unit: 'un' });
    });

    it('1,5 kg: aceita vírgula; a unidade fica a última usada', async () => {
      const lists = new FakeListsBackend(sample());
      renderApp(listPath(L), { profile: ANA, lists });
      await screen.findByRole('heading', { name: 'Mercado', level: 1 });
      const form = quickAdd();
      await userEvent.selectOptions(form.getByLabelText('Unidade'), 'kg');
      await userEvent.clear(form.getByLabelText('Quantidade'));
      await userEvent.type(form.getByLabelText('Quantidade'), '1,5');
      await userEvent.type(form.getByLabelText('Adicionar item'), 'Batata');
      await userEvent.click(form.getByRole('button', { name: 'Adicionar' }));
      expect(await screen.findByText('Batata')).toBeInTheDocument();
      expect(form.getByLabelText('Quantidade')).toHaveValue('1');
      expect(form.getByLabelText('Unidade')).toHaveValue('kg');

      await userEvent.type(form.getByLabelText('Adicionar item'), 'Cebola{Enter}');
      expect(await screen.findByText('Cebola')).toBeInTheDocument();
      await waitFor(() => expect(created(lists)).toHaveLength(2));
      expect(created(lists).map(({ name, quantity, unit }) => ({ name, quantity, unit }))).toEqual([
        { name: 'Batata', quantity: 1.5, unit: 'kg' },
        { name: 'Cebola', quantity: 1, unit: 'kg' },
      ]);
    });

    it('2,5 un: mostra o mesmo erro do editor e não envia nada', async () => {
      const lists = new FakeListsBackend(sample());
      renderApp(listPath(L), { profile: ANA, lists });
      await screen.findByRole('heading', { name: 'Mercado', level: 1 });
      const form = quickAdd();
      await userEvent.clear(form.getByLabelText('Quantidade'));
      await userEvent.type(form.getByLabelText('Quantidade'), '2,5');
      await userEvent.type(form.getByLabelText('Adicionar item'), 'Ovos{Enter}');
      const qty = form.getByLabelText('Quantidade');
      expect(form.getByText('Em "un" a quantidade precisa ser um número inteiro.')).toBeInTheDocument();
      expect(qty).toHaveAttribute('aria-invalid', 'true');
      expect(qty).toHaveFocus(); // o foco vai para o campo com erro
      expect(qty).toHaveAccessibleDescription('Em "un" a quantidade precisa ser um número inteiro.');
      expect(form.getByLabelText('Adicionar item')).toHaveValue('Ovos'); // nada se perde
      expect(screen.queryByRole('checkbox', { name: /Ovos/ })).toBeNull();

      await userEvent.clear(qty);
      await userEvent.type(qty, 'abc');
      await userEvent.click(form.getByRole('button', { name: 'Adicionar' }));
      expect(form.getByText('Digite um número, por exemplo 2 ou 1,5.')).toBeInTheDocument();

      // Corrigido, entra só uma criação: as tentativas inválidas não foram para a fila.
      await userEvent.clear(qty);
      await userEvent.type(qty, '12');
      await userEvent.click(form.getByRole('button', { name: 'Adicionar' }));
      expect(await screen.findByRole('checkbox', { name: /Ovos/ })).toBeInTheDocument();
      expect(qty).not.toHaveAttribute('aria-invalid');
      await waitFor(() => expect(created(lists)).toHaveLength(1));
      expect(created(lists)[0]).toMatchObject({ name: 'Ovos', quantity: 12, unit: 'un' });
    });
  });

  it('edita item: quantidade decimal só em kg/g/L/ml e preço em R$', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(listPath(L), { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Editar Arroz' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Arroz' }));
    const qty = editor.getByLabelText('Quantidade');
    await userEvent.clear(qty);
    await userEvent.type(qty, '1,5');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar item' }));
    expect(screen.getByText(/precisa ser um número inteiro/)).toBeInTheDocument();

    await userEvent.selectOptions(editor.getByLabelText('Unidade'), 'kg');
    const price = screen.getByLabelText('Preço por unidade (R$)');
    await userEvent.clear(price);
    await userEvent.type(price, '12,99');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar item' }));
    expect(await screen.findByText('1,5 kg × R$ 12,99')).toBeInTheDocument();
    expect(screen.getAllByText('R$ 19,49').length).toBeGreaterThan(0); // 19,485 → 19,49
    await waitFor(() => expect(lists.snapshot.items[0]).toMatchObject({ quantity: 1.5, unit: 'kg', priceCents: 1299 }));
  });

  it('sublista recolhe e expande; apagar leva os itens para a lixeira', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(listPath(L), { profile: ANA, lists });
    const toggle = await screen.findByRole('button', { name: /Limpeza/, expanded: true });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('checkbox', { name: /Sabão/ })).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await userEvent.click(screen.getByRole('button', { name: 'Apagar sublista Limpeza' }));
    expect(await screen.findByText(/e os itens dela foram para a lixeira/)).toBeInTheDocument();
    expect(screen.queryByText('Sabão')).not.toBeInTheDocument();
    expect(screen.getByTestId('estimate-value')).toHaveTextContent('R$ 5,00');
  });

  it('finalizar exige item marcado; com "reaproveitar" grava no histórico e abre a compra', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(listPath(L), { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Finalizar compra' }));
    expect(screen.getByText(/Marque pelo menos 1 item/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Arroz/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Finalizar compra' }));
    expect(screen.getByRole('radio', { name: 'Reaproveitar a lista' })).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar e finalizar' }));
    expect(await screen.findByRole('list', { name: 'Itens da compra' })).toHaveTextContent('Arroz');
    expect(lists.snapshot.purchases[0]).toMatchObject({ listName: 'Mercado', totalCents: 500 });
    expect(lists.snapshot.items.every((i) => !i.checked && i.priceCents === null)).toBe(true);
  });

  it('finalizar sem internet fica bloqueado com aviso', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(listPath(L), { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('checkbox', { name: /Arroz/ }));
    setOnline(false);
    await userEvent.click(screen.getByRole('button', { name: 'Finalizar compra' }));
    expect(screen.getByText('Para finalizar a compra é preciso estar com internet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirmar e finalizar' })).toBeDisabled();
  });

  it('lista inexistente mostra aviso', async () => {
    renderApp(listPath(id(99)), { profile: ANA, lists: new FakeListsBackend(sample()) });
    expect(await screen.findByText('Lista não encontrada')).toBeInTheDocument();
  });
});

describe('Lixeira e histórico', () => {
  it('restaura e esvazia com confirmação', async () => {
    const lists = new FakeListsBackend(
      applyOps(sample(), [{ op: 'item.delete', id: id(3) }, { op: 'list.create', id: id(9), name: 'Velha' }, { op: 'list.delete', id: id(9) }], {
        now: new Date().toISOString(),
      }),
    );
    renderApp(PATHS.trash, { profile: ANA, lists });
    const items = await screen.findByRole('list', { name: 'Itens' });
    expect(items).toHaveTextContent(/Arroz.*apagado de vez em 30 dias/);
    await userEvent.click(screen.getByRole('button', { name: 'Restaurar Arroz' }));
    expect(await screen.findByText('"\u2068Arroz\u2069" foi restaurado.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Esvaziar lixeira' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, esvaziar a lixeira' }));
    expect(await screen.findByText('A lixeira está vazia.')).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.lists.map((l) => l.name)).toEqual(['Mercado']));
  });

  it('histórico lista as compras; o detalhe permite apagar com confirmação', async () => {
    const withPurchase = applyOps(
      sample(),
      [
        { op: 'item.update', id: id(3), checked: true },
        { op: 'list.finalize', id: L, purchaseId: id(50), reuse: true },
      ],
      { now: '2026-12-19T15:00:00.000Z' },
    );
    const lists = new FakeListsBackend(withPurchase);
    renderApp(PATHS.history, { profile: ANA, lists });
    const link = await screen.findByRole('link', { name: /Mercado/ });
    expect(link).toHaveTextContent('1 item');
    expect(link).toHaveTextContent('R$ 5,00');
    await userEvent.click(link);
    expect(window.location.pathname + window.location.search).toBe(purchasePath(id(50)));
    expect(screen.getByRole('list', { name: 'Itens da compra' })).toHaveTextContent('1 pacote × R$ 5,00');
    await userEvent.click(screen.getByRole('button', { name: 'Apagar do histórico' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, apagar a compra' }));
    expect(await screen.findByText(/Nenhuma compra finalizada ainda/)).toBeInTheDocument();
  });
});
