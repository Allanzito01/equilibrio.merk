import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPath, purchasePath } from '../../lib/access';
import type { ListOp, ListsSnapshot } from '../../lib/api-types';
import { applyOps, emptySnapshot } from '../../lib/lists/ops';
import { UNDO_MS } from '../../lib/lists/use-delete-undo';
import { ANA_ID, loadDb, resetMockDb, SAMPLE_SHARE_CODE } from '../../lib/mock-store';
import { captureShareCode, forgetShareCode } from '../../lib/share/session';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

// Quem recebe o link fala com a função `share` simulada (mesmas regras do banco).
vi.mock('../../lib/share/client', async () => {
  const { mockShareCall } = await import('../../lib/api-mock');
  return {
    callShare: async (body: Record<string, unknown>) => {
      const r = await mockShareCall(body);
      if (r.body.ok) return { kind: 'ok', data: r.body.data };
      return { kind: 'error', status: r.status, code: r.body.error.code, message: r.body.error.message, opIndex: r.body.error.opIndex ?? null };
    },
  };
});

/*
 * Itens "em falta": arrastar para a esquerda revela Excluir e "Não tem no mercado"
 * (pointer events simulados), o "Mais ações" faz o mesmo pelo teclado, e o extrato
 * mostra os não encontrados.
 */

const id = (n: number) => `48000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(2);
const ARROZ = id(3);
const FEIJAO = id(4);
const SABAO = id(5);
const ROW_WIDTH = 360;
const ACTIONS_WIDTH = 208;

const sample = (): ListsSnapshot =>
  applyOps(
    emptySnapshot(),
    [
      { op: 'list.create', id: L, name: 'Mercado', limitCents: null },
      { op: 'section.create', id: S, listId: L, name: 'Limpeza' },
      { op: 'item.create', id: ARROZ, listId: L, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 2500 },
      { op: 'item.create', id: FEIJAO, listId: L, name: 'Feijão', quantity: 1, unit: 'pacote', priceCents: 900 },
      { op: 'item.create', id: SABAO, listId: L, sectionId: S, name: 'Sabão', quantity: 1, unit: 'un', priceCents: 1000 },
      { op: 'item.update', id: ARROZ, checked: true },
    ],
    { now: '2026-12-25T12:00:00.000Z' },
  );

// jsdom não mede nada: a linha tem 360 px e as ações 208 px.
beforeEach(() => {
  if (typeof window.PointerEvent === 'undefined') {
    class FakePointerEvent extends MouseEvent {
      pointerId: number;
      isPrimary: boolean;
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
        this.isPrimary = init.isPrimary ?? true;
        this.pointerType = init.pointerType ?? 'touch';
      }
    }
    vi.stubGlobal('PointerEvent', FakePointerEvent);
  }
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.classList.contains('swipe-row') ? ROW_WIDTH : this.classList.contains('swipe-row__actions') ? ACTIONS_WIDTH : 0;
    return { width, height: 56, top: 0, left: 0, right: width, bottom: 56, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const rowOf = (name: string) => screen.getByRole('checkbox', { name: new RegExp(name) }).closest('li') as HTMLLIElement;
const contentOf = (name: string) => rowOf(name).querySelector('.swipe-row__content') as HTMLElement;
const actionsOf = (name: string) => rowOf(name).querySelector('.swipe-row__actions') as HTMLElement;

/** Arrasta de x=300 até x=300+dx (e dy na vertical), soltando no fim. */
function swipe(name: string, dx: number, dy = 0) {
  const el = contentOf(name);
  const p = { pointerId: 7, isPrimary: true, pointerType: 'touch' };
  fireEvent.pointerDown(el, { ...p, clientX: 300, clientY: 100 });
  fireEvent.pointerMove(el, { ...p, clientX: 300 + dx / 2, clientY: 100 + dy / 2 });
  fireEvent.pointerMove(el, { ...p, clientX: 300 + dx, clientY: 100 + dy });
  fireEvent.pointerUp(el, { ...p, clientX: 300 + dx, clientY: 100 + dy });
  fireEvent.click(el); // o navegador manda o clique depois de soltar
}

const isOpen = (name: string) => rowOf(name).classList.contains('swipe-row--open');
const sentOps = (lists: FakeListsBackend): ListOp[] => lists.sent.flat();

async function openList(lists = new FakeListsBackend(sample())) {
  renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
  return lists;
}

describe('arrastar para a esquerda', () => {
  it('passando de 30% da largura e soltando, revela Excluir e "Não tem no mercado" (sem executar nada)', async () => {
    const lists = await openList();
    expect(actionsOf('Feijão')).toHaveAttribute('inert');
    swipe('Feijão', -(ROW_WIDTH * 0.35));
    expect(isOpen('Feijão')).toBe(true);
    expect(actionsOf('Feijão')).not.toHaveAttribute('inert');
    const group = within(screen.getByRole('group', { name: 'Ações de Feijão' }));
    expect(group.getByRole('button', { name: 'Não tem no mercado' })).toBeInTheDocument();
    expect(group.getByRole('button', { name: /Excluir/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mais ações para Feijão' })).toHaveAttribute('aria-expanded', 'true');
    // o clique do fim do arraste não marcou o item
    expect(screen.getByRole('checkbox', { name: /Feijão/ })).not.toBeChecked();
    // arrastar até o fim também só revela
    swipe('Sabão', -ROW_WIDTH);
    expect(isOpen('Sabão')).toBe(true);
    expect(isOpen('Feijão')).toBe(false); // uma linha aberta por vez
    expect(screen.getByText('Sabão')).toBeInTheDocument();
    expect(sentOps(lists)).toEqual([]);
  });

  it('soltar antes do limite volta; movimento mais vertical é rolagem; tocar fora fecha; para a direita fecha', async () => {
    await openList();
    swipe('Feijão', -(ROW_WIDTH * 0.25));
    expect(isOpen('Feijão')).toBe(false);
    swipe('Feijão', -150, 200);
    expect(isOpen('Feijão')).toBe(false);
    swipe('Feijão', -150);
    expect(isOpen('Feijão')).toBe(true);
    fireEvent.pointerDown(screen.getByRole('heading', { name: 'Mercado', level: 1 }));
    expect(isOpen('Feijão')).toBe(false);
    swipe('Feijão', -150);
    swipe('Feijão', 150); // de volta para a direita
    expect(isOpen('Feijão')).toBe(false);
  });
});

describe('"Não tem no mercado"', () => {
  it('apaga e risca o item, põe "Em falta", leva para o fim (depois dos pegos) e tira do total; "Tem sim" desfaz', async () => {
    const lists = await openList();
    swipe('Feijão', -150);
    await userEvent.click(screen.getByRole('button', { name: 'Não tem no mercado' }));
    expect(await screen.findByText('"\u2068Feijão\u2069" marcado como não tem no mercado; foi para o fim da lista.')).toBeInTheDocument();
    const loose = screen.getByRole('heading', { name: 'Sem sublista' }).closest('section') as HTMLElement;
    const names = within(loose).getAllByRole('checkbox').map((c) => c.closest('li')?.querySelector('.item__name bdi')?.textContent);
    expect(names).toEqual(['Arroz', 'Feijão']); // pego antes do em falta
    expect(contentOf('Feijão')).toHaveClass('item--missing');
    expect(within(rowOf('Feijão')).getByText('Em falta')).toBeInTheDocument();
    expect(isOpen('Feijão')).toBe(false);
    // Sem sublista: 1 de 2 no carrinho · 1 em falta; estimativa só com o Arroz
    expect(within(loose).getByText(/1 de 2 no carrinho · 1 em falta/)).toBeInTheDocument();
    expect(loose.querySelector('.sublist__meta strong')).toHaveTextContent('R$ 25,00');
    await waitFor(() => expect(sentOps(lists)).toContainEqual({ op: 'item.set_unavailable', id: FEIJAO, value: true }));
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === FEIJAO)?.unavailable).toBe(true));

    swipe('Feijão', -150);
    await userEvent.click(screen.getByRole('button', { name: 'Tem sim' }));
    expect(contentOf('Feijão')).not.toHaveClass('item--missing');
    expect(screen.getByText('"\u2068Feijão\u2069" voltou para os itens a pegar.')).toBeInTheDocument();
    await waitFor(() => expect(sentOps(lists)).toContainEqual({ op: 'item.set_unavailable', id: FEIJAO, value: false }));
  });

  it('marcar como pego limpa o "em falta"', async () => {
    const lists = await openList();
    swipe('Feijão', -150);
    await userEvent.click(screen.getByRole('button', { name: 'Não tem no mercado' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Feijão/ }));
    expect(screen.getByRole('checkbox', { name: /Feijão/ })).toBeChecked();
    expect(contentOf('Feijão')).not.toHaveClass('item--missing');
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === FEIJAO)).toMatchObject({ checked: true, unavailable: false }));
  });
});

describe('Excluir com Desfazer', () => {
  it('exclui sem confirmar (lixeira) e "Desfazer" traz o item de volta', async () => {
    const lists = await openList();
    swipe('Feijão', -150);
    await userEvent.click(screen.getByRole('button', { name: /Excluir/ }));
    expect(screen.queryByRole('checkbox', { name: /Feijão/ })).not.toBeInTheDocument();
    const toast = screen.getByTestId('undo-toast');
    expect(toast).toHaveTextContent('Item excluído');
    expect(screen.getByText('"\u2068Feijão\u2069" excluído.')).toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === FEIJAO)?.deletedAt).not.toBeNull());
    await userEvent.click(within(toast).getByRole('button', { name: 'Desfazer a exclusão de Feijão' }));
    expect(await screen.findByRole('checkbox', { name: /Feijão/ })).toBeInTheDocument();
    expect(screen.queryByTestId('undo-toast')).not.toBeInTheDocument();
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === FEIJAO)?.deletedAt).toBeNull());
    expect(sentOps(lists).map((o) => o.op)).toEqual(['item.delete', 'item.restore']);
  });

  it('o aviso some depois de 5 s e o item fica na lixeira', async () => {
    const lists = await openList();
    vi.useFakeTimers();
    swipe('Feijão', -150);
    fireEvent.click(screen.getByRole('button', { name: /Excluir/ }));
    expect(screen.getByTestId('undo-toast')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(UNDO_MS - 100));
    expect(screen.getByTestId('undo-toast')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByTestId('undo-toast')).not.toBeInTheDocument();
    vi.useRealTimers();
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === FEIJAO)?.deletedAt).not.toBeNull());
  });
});

describe('teclado: "Mais ações"', () => {
  it('abre as ações com o foco na primeira; Esc fecha e devolve o foco; Excluir leva o foco ao Desfazer', async () => {
    await openList();
    const more = screen.getByRole('button', { name: 'Mais ações para Feijão' });
    more.focus();
    await userEvent.keyboard('{Enter}');
    expect(isOpen('Feijão')).toBe(true);
    expect(screen.getByRole('button', { name: 'Não tem no mercado' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(isOpen('Feijão')).toBe(false);
    expect(more).toHaveFocus();
    expect(actionsOf('Feijão')).toHaveAttribute('inert');

    await userEvent.keyboard('{Enter}');
    await userEvent.tab();
    expect(screen.getByRole('button', { name: /Excluir/ })).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Desfazer a exclusão de Feijão' })).toHaveFocus();
  });

  it('"Não tem no mercado" pelo teclado deixa o foco no "Mais ações" do item (que mudou de lugar)', async () => {
    await openList();
    screen.getByRole('button', { name: 'Mais ações para Feijão' }).focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard('{Enter}');
    expect(contentOf('Feijão')).toHaveClass('item--missing');
    expect(screen.getByRole('button', { name: 'Mais ações para Feijão' })).toHaveFocus();
  });
});

describe('comprador pelo link', () => {
  beforeEach(() => {
    localStorage.clear();
    forgetShareCode();
    resetMockDb();
  });

  async function openShared() {
    window.history.replaceState(null, '', `/compartilhada#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
  }

  const serverItem = (name: string) => loadDb().lists?.[ANA_ID]?.items.find((i) => i.name === name);

  it('o mesmo gesto: "Não tem no mercado" vai pelo link; Excluir só é enviado quando o aviso some (Desfazer não envia nada)', async () => {
    await openShared();
    swipe('Detergente', -150);
    await userEvent.click(screen.getByRole('button', { name: 'Não tem no mercado' }));
    await waitFor(() => expect(serverItem('Detergente 500 ml')?.unavailable).toBe(true), { timeout: 4000 });

    swipe('Esponja', -150);
    await userEvent.click(screen.getByRole('button', { name: /Excluir/ }));
    expect(screen.queryByRole('checkbox', { name: /Esponja/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer a exclusão de Esponja' }));
    expect(screen.getByRole('checkbox', { name: /Esponja/ })).toBeInTheDocument();
    expect(serverItem('Esponja')?.deletedAt).toBeNull();

    swipe('Esponja', -150);
    await userEvent.click(screen.getByRole('button', { name: /Excluir/ }));
    expect(serverItem('Esponja')?.deletedAt).toBeNull(); // ainda esperando o Desfazer
    await waitFor(() => expect(serverItem('Esponja')?.deletedAt).not.toBeNull(), { timeout: UNDO_MS + 4000 });
  }, 15_000);
});

describe('extrato', () => {
  it('mostra NÃO ENCONTRADOS com os itens em falta, sem valor', async () => {
    let s = sample();
    s = applyOps(s, [{ op: 'item.set_unavailable', id: FEIJAO, value: true }, { op: 'list.finalize', id: L, purchaseId: id(70), reuse: true }], {
      now: '2026-12-25T13:00:00.000Z',
    });
    renderApp(purchasePath(id(70)), { profile: ANA, lists: new FakeListsBackend(s) });
    const missing = await screen.findByRole('region', { name: /NÃO ENCONTRADOS no mercado/ });
    expect(within(missing).getByText('Feijão')).toBeInTheDocument();
    expect(within(missing).getByText('1 pacote')).toBeInTheDocument();
    expect(missing).not.toHaveTextContent('R$');
    expect(within(screen.getByRole('list', { name: 'Itens da compra' })).queryByText('Feijão')).not.toBeInTheDocument();
  });
});
