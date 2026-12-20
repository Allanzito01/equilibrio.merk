import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { comparePath, listPath, PATHS } from '../../lib/access';
import type { ListOp, ListsSnapshot } from '../../lib/api-types';
import { applyOps, emptySnapshot } from '../../lib/lists/ops';
import { CACHE_KEY, PRICES_KEY } from '../../lib/lists/store';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

// Parte 3 nas telas: mercados, último preço, estimativa, comparar mercados e sugestões.

const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CENTRAL = id(1);
const ATACADAO = id(2);
const L = id(10);
const T1 = '2026-12-01T12:00:00.000Z';
const T2 = '2026-12-10T12:00:00.000Z';

const apply = (s: ListsSnapshot, ops: ListOp[], now: string) => applyOps(s, ops, { now });

/** Duas compras finalizadas (Central em 01/12, Atacadão em 10/12) e a lista "Mercado" do Central. */
function sample(): ListsSnapshot {
  let s: ListsSnapshot = { ...emptySnapshot(), pricePoints: [] };
  s = apply(s, [
    { op: 'market.create', id: CENTRAL, name: 'Central', note: 'Centro' },
    { op: 'market.create', id: ATACADAO, name: 'Atacadão' },
    { op: 'list.create', id: id(20), name: 'Velha 1' },
    { op: 'item.create', id: id(21), listId: id(20), name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 2390 },
    { op: 'item.create', id: id(22), listId: id(20), name: 'Feijão', quantity: 1, unit: 'pacote', priceCents: 849 },
    { op: 'item.create', id: id(23), listId: id(20), name: 'Tomate', quantity: 1, unit: 'kg', priceCents: 899 },
    { op: 'item.update', id: id(21), checked: true },
    { op: 'item.update', id: id(22), checked: true },
    { op: 'item.update', id: id(23), checked: true },
    { op: 'list.finalize', id: id(20), purchaseId: id(29), reuse: false, marketId: CENTRAL },
  ], T1);
  s = apply(s, [
    { op: 'list.create', id: id(30), name: 'Velha 2' },
    { op: 'item.create', id: id(31), listId: id(30), name: 'arroz', quantity: 1, unit: 'pacote', priceCents: 2290 },
    { op: 'item.create', id: id(32), listId: id(30), name: 'FEIJAO', quantity: 1, unit: 'pacote', priceCents: 799 },
    { op: 'item.update', id: id(31), checked: true },
    { op: 'item.update', id: id(32), checked: true },
    { op: 'list.finalize', id: id(30), purchaseId: id(39), reuse: false, marketId: ATACADAO },
  ], T2);
  return apply(s, [
    { op: 'list.create', id: L, name: 'Mercado', marketId: CENTRAL },
    { op: 'item.create', id: id(11), listId: L, name: 'Arroz', quantity: 2, unit: 'pacote' },
    { op: 'item.create', id: id(12), listId: L, name: 'Feijão', quantity: 1, unit: 'pacote', priceCents: 1000 },
    { op: 'item.create', id: id(13), listId: L, name: 'Tomate', quantity: 500, unit: 'g' },
  ], T2);
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

afterEach(() => setOnline(true));

async function openList(lists: FakeListsBackend) {
  renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
}

describe('último preço e estimativa (D4, D5)', () => {
  it('a linha do item sem preço mostra o último preço do MERCADO DA LISTA; a estimativa avisa quantos vieram do histórico', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    // Arroz: Central (lista) R$ 23,90 ganha do Atacadão R$ 22,90, mesmo sendo mais antigo.
    expect(await screen.findByText(/2 pacote · sem preço · último R\$ 23,90 \/ pacote/)).toBeInTheDocument();
    expect(screen.getByText(/500 g · sem preço · último R\$ 8,99 \/ kg/)).toBeInTheDocument();
    // 2 × 23,90 + 10,00 (digitado) + 0,5 kg × 8,99 (4,495 → 4,50) = 62,30
    expect(screen.getByTestId('estimate-value')).toHaveTextContent('R$ 62,30');
    expect(screen.getByTestId('estimate-note')).toHaveTextContent('inclui 2 preços do histórico');
    expect(screen.getByTestId('total-value')).toHaveTextContent('R$ 0,00'); // o carrinho não muda
    expect(lists.summaryCalls.at(-1)).toEqual(['arroz', 'feijao', 'tomate']);
  });

  it('o editor mostra "Último" com mercado e data; "Usar" preenche o preço (nunca sozinho)', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    await screen.findByText(/último R\$ 23,90/);
    await userEvent.click(screen.getByRole('button', { name: 'Editar Arroz' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Arroz' }));
    const box = editor.getByRole('group', { name: 'Último preço pago' });
    expect(box).toHaveTextContent('Último: R$ 23,90 / pacote · Central · 01/12');
    expect(box).toHaveTextContent('No mercado desta lista.');
    expect(editor.getByLabelText('Preço por unidade (R$)')).toHaveValue('');
    await userEvent.click(within(box).getByRole('button', { name: /Usar o último preço/ }));
    expect(editor.getByLabelText('Preço por unidade (R$)')).toHaveValue('23,90');
    await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === id(11))?.priceCents).toBe(2390));
  });

  it('[QA-35] item em g com R$ 8,99/kg (não cabe em ¢/g): "Usar em kg" troca a unidade, converte 500 g → 0,5 kg e avisa', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    await screen.findByText(/último R\$ 8,99 \/ kg/);
    await userEvent.click(screen.getByRole('button', { name: 'Editar Tomate' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Tomate' }));
    const box = within(editor.getByRole('group', { name: 'Último preço pago' }));
    expect(box.queryByRole('button', { name: /^Usar o último preço,/ })).not.toBeInTheDocument();
    await userEvent.click(box.getByRole('button', { name: 'Usar o último preço em kg, R$ 8,99 / kg' }));
    expect(editor.getByLabelText('Unidade')).toHaveValue('kg');
    expect(editor.getByLabelText('Quantidade')).toHaveValue('0,5');
    expect(editor.getByLabelText('Preço por unidade (R$)')).toHaveValue('8,99');
    expect(box.getByRole('status')).toHaveTextContent('Unidade trocada para kg (500 g = 0,5 kg).');
    // Em kg o preço cabe exato: volta o "Usar" comum.
    expect(box.getByRole('button', { name: /^Usar o último preço,/ })).toBeInTheDocument();
    await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === id(13))).toMatchObject({ unit: 'kg', quantity: 0.5, priceCents: 899 }));
    // a linha fica igual à estimativa de antes (0,5 × 8,99 = 4,50)
    expect(await screen.findByText(/0,5 kg × R\$ 8,99/)).toBeInTheDocument();
  });

  it('[QA-35] quantidade em g que não cabe em 3 casas no kg: sem botão, só a dica; nunca preenche 0', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    await screen.findByText(/último R\$ 8,99 \/ kg/);
    await userEvent.click(screen.getByRole('button', { name: 'Editar Tomate' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Tomate' }));
    await userEvent.clear(editor.getByLabelText('Quantidade'));
    await userEvent.type(editor.getByLabelText('Quantidade'), '2,5');
    const box = within(editor.getByRole('group', { name: 'Último preço pago' }));
    expect(box.queryByRole('button')).not.toBeInTheDocument();
    expect(editor.getByRole('group', { name: 'Último preço pago' })).toHaveTextContent('Para usar este preço, troque a unidade para kg.');
    expect(editor.getByLabelText('Preço por unidade (R$)')).toHaveValue('');
  });

  it('price_summary com HTTP 400 (22023): a tela segue, sem último preço', async () => {
    const lists = new FakeListsBackend(sample());
    lists.readsFail = true;
    await openList(lists);
    await waitFor(() => expect(lists.summaryCalls.length).toBeGreaterThan(0));
    expect(screen.queryByText(/último R\$/)).toBeNull();
    expect(screen.getByTestId('estimate-value')).toHaveTextContent('R$ 10,00');
    expect(screen.queryByTestId('estimate-note')).toBeNull();
  });
});

describe('comparar mercados (D6)', () => {
  it('cobertura e total por mercado; "Mais barato" só com cobertura completa; mais barato por item; "confira no caixa"', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    await userEvent.click(screen.getByRole('link', { name: 'Comparar mercados' }));
    expect(await screen.findByRole('heading', { name: 'Comparar mercados', level: 1 })).toBeInTheDocument();
    expect(window.location.pathname).toBe(comparePath(L));
    const ranking = await screen.findByRole('list', { name: 'Mercados comparados' });
    const rows = within(ranking).getAllByRole('listitem');
    // Central: 2 × 23,90 + 8,49 + 4,50 = 60,79 (3 de 3); Atacadão: 2 × 22,90 + 7,99 = 53,79 (2 de 3).
    expect(rows[0]).toHaveTextContent('Central');
    expect(rows[0]).toHaveTextContent('3 de 3 itens');
    expect(rows[0]).toHaveTextContent('R$ 60,79');
    expect(rows[0]).toHaveTextContent('Mais barato');
    expect(rows[1]).toHaveTextContent('Atacadão');
    expect(rows[1]).toHaveTextContent('2 de 3 itens com preço');
    expect(rows[1]).not.toHaveTextContent('Mais barato'); // mais barato no total, mas faltam preços
    const perItem = within(screen.getByRole('list', { name: 'Mais barato por item' })).getAllByRole('listitem');
    expect(perItem[0]).toHaveTextContent('Arroz');
    expect(perItem[0]).toHaveTextContent('Atacadão');
    expect(perItem[0]).toHaveTextContent('R$ 45,80');
    expect(perItem[2]).toHaveTextContent('Central');
    expect(screen.getByText(/confira no caixa/)).toBeInTheDocument();
  });

  it('nenhum mercado com todos os itens: aviso "Faltam preços" e nenhum destaque', async () => {
    const s = sample();
    const lists = new FakeListsBackend(applyOps(s, [{ op: 'item.create', id: id(14), listId: L, name: 'Sal', quantity: 1, unit: 'un' }], { now: T2 }));
    renderApp(comparePath(L), { profile: ANA, lists });
    expect(await screen.findByText('Faltam preços')).toBeInTheDocument();
    expect(screen.queryByText('Mais barato')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Mais barato por item' })).getByText('sem preço em mercados')).toBeInTheDocument();
  });

  it('sem internet usa o cache do aparelho e mostra "Preços de <data>"', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(comparePath(L), { profile: ANA, lists });
    await screen.findByText('Mais barato');
    // Reabre o app sem internet: listas e preços vêm do aparelho.
    expect(localStorage.getItem(CACHE_KEY)).not.toBeNull();
    expect(localStorage.getItem(PRICES_KEY)).not.toBeNull();
    document.body.innerHTML = '';
    lists.offline = true;
    setOnline(false);
    renderApp(comparePath(L), { profile: ANA, lists });
    expect(await screen.findByText('Mais barato')).toBeInTheDocument();
    expect(screen.getByTestId('prices-date')).toHaveTextContent(/Preços de \d{2}\/\d{2}/);
  });

  it('lista que não existe: aviso, sem quebrar', async () => {
    renderApp(comparePath(id(99)), { profile: ANA, lists: new FakeListsBackend(sample()) });
    expect(await screen.findByText('Lista não encontrada')).toBeInTheDocument();
  });
});

describe('mercados (D1, D2)', () => {
  it('Meus mercados: cadastra, edita a observação e apaga com confirmação', async () => {
    const lists = new FakeListsBackend(sample());
    renderApp(PATHS.home, { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('link', { name: 'Meus mercados' }));
    expect(await screen.findByRole('heading', { name: 'Meus mercados', level: 1 })).toBeInTheDocument();
    expect(screen.getByText('2 de 30')).toBeInTheDocument();
    const form = within(screen.getByRole('form', { name: 'Novo mercado' }));
    await userEvent.click(form.getByRole('button', { name: 'Cadastrar mercado' }));
    expect(form.getByText(/Informe o nome do mercado/)).toBeInTheDocument();
    await userEvent.type(form.getByLabelText('Nome do mercado'), '  Feira   livre ');
    await userEvent.type(form.getByLabelText('Observação (opcional)'), 'Sábado');
    await userEvent.click(form.getByRole('button', { name: 'Cadastrar mercado' }));
    expect(await screen.findByText('Mercado "\u2068Feira livre\u2069" criado.')).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.markets.find((m) => m.name === 'Feira livre')?.note).toBe('Sábado'));

    await userEvent.click(screen.getByRole('button', { name: 'Editar Central' }));
    const edit = within(screen.getByRole('form', { name: 'Editar o mercado Central' }));
    await userEvent.clear(edit.getByLabelText('Observação (opcional)'));
    await userEvent.click(edit.getByRole('button', { name: 'Salvar mercado' }));
    await waitFor(() => expect(lists.snapshot.markets.find((m) => m.id === CENTRAL)?.note).toBeNull());

    await userEvent.click(screen.getByRole('button', { name: 'Editar Atacadão' }));
    await userEvent.click(screen.getByRole('button', { name: 'Apagar mercado' }));
    expect(screen.getByText(/será apagado de vez/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sim, apagar o mercado' }));
    await waitFor(() => expect(lists.snapshot.markets.some((m) => m.id === ATACADAO)).toBe(false));
    expect(lists.snapshot.purchases.find((p) => p.id === id(39))).toMatchObject({ marketId: null, marketName: 'Atacadão' });
  });

  it('ajustes da lista: "Onde vou comprar" com "Novo mercado…" cria o mercado e o liga à lista', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    expect(screen.getByTestId('list-market')).toHaveTextContent('Onde vou comprar: Central');
    await userEvent.click(screen.getByRole('button', { name: 'Editar nome, limite e mercado' }));
    await userEvent.selectOptions(screen.getByLabelText('Onde vou comprar'), 'Novo mercado…');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar lista' }));
    expect(screen.getByText(/Informe o nome do mercado/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Nome do mercado novo'), 'Sacolão');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar lista' }));
    expect(await screen.findByText('Lista atualizada.')).toBeInTheDocument();
    expect(screen.getByTestId('list-market')).toHaveTextContent('Onde vou comprar: Sacolão');
    await waitFor(() => {
      const market = lists.snapshot.markets.find((m) => m.name === 'Sacolão');
      expect(market && lists.snapshot.lists.find((l) => l.id === L)?.marketId).toBe(market?.id);
    });
  });

  it('finalizar confirma o mercado da lista e deixa trocar (vai na op, só nesta compra)', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    await userEvent.click(screen.getByRole('checkbox', { name: /Feijão/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Finalizar compra' }));
    const select = screen.getByLabelText('Mercado desta compra');
    expect(select).toHaveValue(CENTRAL);
    await userEvent.selectOptions(select, 'Atacadão');
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar e finalizar' }));
    expect(await screen.findByRole('heading', { name: 'Mercado', level: 1 })).toBeInTheDocument(); // detalhe da compra
    const finalize = lists.sent.flat().find((op) => op.op === 'list.finalize');
    expect(finalize).toMatchObject({ marketId: ATACADAO });
    expect(screen.getByText(/Atacadão/)).toBeInTheDocument();
    expect(lists.snapshot.lists.find((l) => l.id === L)?.marketId).toBe(CENTRAL);
  });
});

describe('sugestões no "Adicionar item" (D7, combobox ARIA 1.2)', () => {
  it('mostra itens já comprados; setas + Enter escolhem e preenchem nome e unidade (quantidade fica)', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    const form = within(screen.getByRole('form', { name: 'Novo item' }));
    const name = form.getByRole('combobox', { name: 'Adicionar item' });
    expect(name).toHaveAttribute('aria-expanded', 'false');
    await userEvent.clear(form.getByLabelText('Quantidade'));
    await userEvent.type(form.getByLabelText('Quantidade'), '3');
    await userEvent.type(name, 'ARR');
    const listbox = await screen.findByRole('listbox', { name: 'Sugestões de itens já comprados' });
    expect(name).toHaveAttribute('aria-expanded', 'true');
    expect(name).toHaveAttribute('aria-controls', listbox.id);
    const options = within(listbox).getAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['arrozpacote']); // a grafia mais recente
    await userEvent.keyboard('{ArrowDown}');
    expect(name).toHaveAttribute('aria-activedescendant', options[0]?.id);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await userEvent.keyboard('{Enter}');
    expect(name).toHaveValue('arroz');
    expect(form.getByLabelText('Unidade')).toHaveValue('pacote');
    expect(form.getByLabelText('Quantidade')).toHaveValue('3');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(lists.sent.flat().some((op) => op.op === 'item.create')).toBe(false); // escolher não adiciona
    await userEvent.keyboard('{Enter}'); // agora sim: Enter sem opção ativa adiciona
    await waitFor(() => expect(lists.sent.flat().find((op) => op.op === 'item.create')).toMatchObject({ name: 'arroz', quantity: 3, unit: 'pacote' }));
  });

  it('Esc fecha; com falha (400) ou sem internet não aparece nada e dá para adicionar normalmente', async () => {
    const lists = new FakeListsBackend(sample());
    await openList(lists);
    const name = screen.getByRole('combobox', { name: 'Adicionar item' });
    await userEvent.type(name, 'fei');
    await screen.findByRole('listbox');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(name).toHaveValue('fei');

    lists.readsFail = true;
    await userEvent.clear(name);
    await userEvent.type(name, 'tom');
    await waitFor(() => expect(lists.suggestCalls.at(-1)).toBe('tom'));
    expect(screen.queryByRole('listbox')).toBeNull();

    setOnline(false);
    const calls = lists.suggestCalls.length;
    await userEvent.clear(name);
    await userEvent.type(name, 'Sal{Enter}');
    expect(await screen.findByText('"Sal" adicionado.')).toBeInTheDocument();
    expect(lists.suggestCalls.length).toBe(calls);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
