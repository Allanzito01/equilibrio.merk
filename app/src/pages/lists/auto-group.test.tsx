import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPath } from '../../lib/access';
import type { ListsSnapshot } from '../../lib/api-types';
import { AUTO_GROUP_KEY } from '../../lib/categories/setting';
import { GROUP_TOAST_MS } from '../../components/lists/GroupToast';
import { emptySnapshot } from '../../lib/lists/ops';
import { CATEGORIES_KEY } from '../../lib/lists/store';
import { resetMockDb } from '../../lib/mock-store';
import { forgetShareCode } from '../../lib/share/session';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

const id = (n: number) => `93000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);

function snapshot(sections: { id: string; name: string }[] = []): ListsSnapshot {
  const at = '2026-12-25T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    sections: sections.map((s, i) => ({ ...row, id: s.id, listId: L, name: s.name, position: i })),
  };
}

async function open(lists = new FakeListsBackend(snapshot())) {
  renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
  return lists;
}

async function add(name: string) {
  const field = screen.getByRole('combobox', { name: 'Adicionar item' });
  await userEvent.clear(field);
  await userEvent.type(field, name);
  await userEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
}

const sectionNames = () => screen.queryAllByRole('region', { name: /^Sublista / }).map((r) => r.getAttribute('aria-label')?.replace('Sublista ', ''));
const inSection = (section: string) => within(screen.getByRole('region', { name: `Sublista ${section}` }));
const toast = () => document.querySelector('.group-toast') as HTMLElement | null;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetShareCode();
  resetMockDb();
});
afterEach(() => vi.useRealTimers());

describe('agrupar ao adicionar', () => {
  it('lista vazia: "sabão em pó" e "pão" criam Limpeza e Padaria, com o aviso "Adicionado em …"', async () => {
    const lists = await open();
    await add('sabão em pó');
    expect(sectionNames()).toEqual(['Limpeza']);
    expect(inSection('Limpeza').getByRole('checkbox', { name: /sabão em pó/ })).toBeInTheDocument();
    expect(toast()).toHaveTextContent('Adicionado em Limpeza');
    expect(within(toast() as HTMLElement).getByRole('button', { name: 'Trocar a sublista de sabão em pó' })).toBeInTheDocument();
    await add('pão');
    expect(sectionNames()).toEqual(['Limpeza', 'Padaria']);
    expect(toast()).toHaveTextContent('Adicionado em Padaria');
    // o foco continua no campo para o próximo item
    expect(screen.getByRole('combobox', { name: 'Adicionar item' })).toHaveFocus();
    await waitFor(() => expect(lists.snapshot.sections.map((s) => s.name)).toEqual(['Limpeza', 'Padaria']));
    // e o servidor (falso, como a 0019) aprendeu
    expect(lists.categories.map((c) => [c.itemKey, c.group]).sort()).toEqual([
      ['pao', 'Padaria'],
      ['sabao em po', 'Limpeza'],
    ]);
  });

  it('usa a sublista que já existe; item desconhecido fica sem sublista e sem aviso', async () => {
    const S = id(9);
    await open(new FakeListsBackend(snapshot([{ id: S, name: 'Limpeza' }])));
    await add('Detergente Ypê');
    expect(sectionNames()).toEqual(['Limpeza']);
    expect(inSection('Limpeza').getByRole('checkbox', { name: /Detergente Ypê/ })).toBeInTheDocument();
    expect(toast()).toHaveTextContent('Adicionado em Limpeza');
    await userEvent.click(screen.getByRole('button', { name: 'Fechar aviso' }));
    await add('Presente da vovó');
    expect(toast()).toBeNull();
    expect(screen.getByRole('region', { name: 'Sem sublista' }) ?? null).toBeTruthy();
  });

  it('sublista escolhida em "Em qual sublista" manda', async () => {
    const S = id(9);
    await open(new FakeListsBackend(snapshot([{ id: S, name: 'Diversos' }])));
    await userEvent.selectOptions(screen.getByLabelText('Em qual sublista'), S);
    await add('sabão em pó');
    expect(sectionNames()).toEqual(['Diversos']);
    expect(toast()).toBeNull();
  });

  it('memória da conta ganha do dicionário (lida ao abrir a lista e guardada no aparelho)', async () => {
    const lists = new FakeListsBackend(snapshot());
    lists.categories = [{ itemKey: 'sabao em po', group: 'Lavanderia', subgroup: null, hits: 3, updatedAt: '2026-12-24T10:00:00.000Z' }];
    await open(lists);
    await waitFor(() => expect(lists.categoryCalls).toBe(1));
    await waitFor(() => expect(localStorage.getItem(CATEGORIES_KEY)).toContain('Lavanderia'));
    await add('Sabão em pó Omo');
    expect(sectionNames()).toEqual(['Lavanderia']);
    expect(toast()).toHaveTextContent('Adicionado em Lavanderia');
  });

  it('"Trocar" move o item; a sublista criada só para ele sai; o cache aprende na hora', async () => {
    const S = id(9);
    const lists = await open(new FakeListsBackend(snapshot([{ id: S, name: 'Casa' }])));
    await add('sabão em pó');
    expect(sectionNames()).toEqual(['Casa', 'Limpeza']);
    await userEvent.click(screen.getByRole('button', { name: 'Trocar a sublista de sabão em pó' }));
    const select = screen.getByLabelText('Mover sabão em pó para');
    expect(select).toHaveFocus();
    await userEvent.selectOptions(select, S);
    await userEvent.click(screen.getByRole('button', { name: 'Mover' }));
    expect(toast()).toBeNull();
    expect(sectionNames()).toEqual(['Casa']);
    expect(inSection('Casa').getByRole('checkbox', { name: /sabão em pó/ })).toBeInTheDocument();
    expect(screen.getByText(/sabão em pó.*foi para.*Casa/)).toBeInTheDocument();
    // otimista: o próximo "sabão em pó" já vai para Casa, mesmo antes do servidor responder
    expect(JSON.parse(localStorage.getItem(CATEGORIES_KEY) ?? '{}').data).toMatchObject({ 'sabao em po': 'Casa' });
    await add('Sabão em pó Brilhante');
    expect(sectionNames()).toEqual(['Casa']);
    await waitFor(() => expect(lists.categories.find((c) => c.itemKey === 'sabao em po')?.group).toBe('Casa'));
  });

  it('o aviso some sozinho depois de alguns segundos', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    await add('pão');
    expect(toast()).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => {
      vi.advanceTimersByTime(GROUP_TOAST_MS + 100);
    });
    expect(toast()).toBeNull();
  });

  it('desligar "Agrupar automaticamente" (guardado no aparelho) volta ao comportamento antigo', async () => {
    await open();
    const toggle = screen.getByRole('checkbox', { name: /Agrupar automaticamente/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(localStorage.getItem(AUTO_GROUP_KEY)).toBe('off');
    await add('sabão em pó');
    expect(sectionNames()).toEqual([]);
    expect(toast()).toBeNull();
    await userEvent.click(toggle);
    expect(localStorage.getItem(AUTO_GROUP_KEY)).toBeNull();
    await add('pão');
    expect(sectionNames()).toEqual(['Padaria']);
  });
});
