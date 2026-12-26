import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRICE_SETTLE_MS } from '../../components/lists/PriceMic';
import { listPath } from '../../lib/access';
import type { ListsSnapshot } from '../../lib/api-types';
import { emptySnapshot } from '../../lib/lists/ops';
import { resetMockDb } from '../../lib/mock-store';
import { forgetShareCode } from '../../lib/share/session';
import { FakeRecognition, installFakeSpeech, uninstallFakeSpeech } from '../../test/fake-speech';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

const id = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(9);

function snapshot(): ListsSnapshot {
  const at = '2026-12-20T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  const item = (n: number, name: string, position: number, checked = false, sectionId: string | null = null) => ({
    ...row, id: id(n), listId: L, sectionId, name, quantity: 1, unit: 'un' as const, priceCents: null, checked, position,
  });
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    sections: [{ ...row, id: S, listId: L, name: 'Limpeza', position: 0 }],
    items: [
      item(2, 'Arroz', 0),
      item(3, 'Feijão', 1, true),
      item(4, 'Café', 2),
      item(5, 'Sabão', 3, true, S),
      item(6, 'Esponja', 4, false, S),
    ],
  };
}

async function open() {
  const lists = new FakeListsBackend(snapshot());
  renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
  return lists;
}

const names = (root: HTMLElement) => [...root.querySelectorAll('.item__name bdi')].map((b) => b.textContent);
const item = (lists: FakeListsBackend, n: number) => lists.snapshot.items.find((i) => i.id === id(n));

async function openEditor(name: string) {
  await userEvent.click(screen.getByRole('button', { name: `Editar ${name}` }));
  return screen.getByRole('dialog', { name: `Editar ${name}` });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetShareCode();
  resetMockDb();
});
afterEach(() => {
  uninstallFakeSpeech();
  vi.useRealTimers();
});

/** A escuta do preço termina sozinha depois de uma pausa (PRICE_SETTLE_MS) após a última fala. */
async function settle() {
  await act(async () => {
    vi.advanceTimersByTime(PRICE_SETTLE_MS + 50);
  });
}

describe('ordem: não pegos em cima, pegos embaixo', () => {
  it('em cada sublista e na parte sem sublista, mantendo a ordem dentro de cada bloco', async () => {
    await open();
    const lists = screen.getAllByRole('list').filter((l) => l.classList.contains('sublist__items'));
    const all = lists.map(names);
    expect(all).toContainEqual(['Arroz', 'Café', 'Feijão']);
    expect(all).toContainEqual(['Esponja', 'Sabão']);
  });

  it('marcar move o item para o fim, anuncia e o foco fica na caixa dele', async () => {
    await open();
    const arroz = screen.getByRole('checkbox', { name: /Arroz/ });
    await userEvent.click(arroz);
    const list = arroz.closest('ul') as HTMLElement;
    expect(names(list)).toEqual(['Café', 'Arroz', 'Feijão']);
    expect(screen.getByRole('checkbox', { name: /Arroz/ })).toHaveFocus();
    expect(screen.getByText(/Arroz.*marcado como pego; foi para o fim da lista\./)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: /Feijão/ }));
    expect(names(list)).toEqual(['Feijão', 'Café', 'Arroz']);
    expect(screen.getByRole('checkbox', { name: /Feijão/ })).toHaveFocus();
    expect(screen.getByText(/Feijão.*desmarcado; voltou para os itens a pegar\./)).toBeInTheDocument();
  });
});

describe('editar no mercado', () => {
  it('abre como diálogo com foco no preço selecionado e inputmode decimal', async () => {
    await open();
    const dialog = await openEditor('Arroz');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    const price = within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement;
    expect(price).toHaveFocus();
    expect(price).toHaveAttribute('inputmode', 'decimal');
    // Salvar e Apagar ficam no rodapé fixo da folha, fora da área que rola.
    const footer = dialog.querySelector('.sheet__footer') as HTMLElement;
    expect(within(footer).getByRole('button', { name: 'Salvar item' })).toBeInTheDocument();
    expect(within(footer).getByRole('button', { name: 'Apagar item' })).toBeInTheDocument();
    expect(dialog.querySelector('.sheet__body')).toContainElement(price);
  });

  it('o valor existente vem selecionado para sobrescrever', async () => {
    const lists = new FakeListsBackend(snapshot());
    lists.snapshot = { ...lists.snapshot, items: lists.snapshot.items.map((i) => (i.id === id(2) ? { ...i, priceCents: 1299 } : i)) };
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByRole('heading', { name: 'Mercado', level: 1 });
    const dialog = await openEditor('Arroz');
    const price = within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement;
    expect(price.value).toBe('12,99');
    expect([price.selectionStart, price.selectionEnd]).toEqual([0, 5]);
    await userEvent.keyboard('8,49');
    expect(price.value).toBe('8,49');
  });

  it('Esc fecha a edição sem salvar e devolve o foco ao botão Editar', async () => {
    const lists = await open();
    await openEditor('Arroz');
    await userEvent.keyboard('5');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(item(lists, 2)?.priceCents).toBeNull();
  });
});

describe('"Marcar como pego?" depois de salvar o preço', () => {
  it('item não pego: pergunta; foco em "Sim"; Sim marca, move e o foco fica no item', async () => {
    const lists = await open();
    const dialog = await openEditor('Arroz');
    await userEvent.keyboard('12,90');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    const ask = screen.getByRole('alertdialog', { name: 'Marcar Arroz como pego?' });
    const yes = within(ask).getByRole('button', { name: 'Sim, marcar' });
    expect(yes).toHaveFocus();
    expect(within(ask).getByRole('button', { name: 'Agora não' })).toBeInTheDocument();
    await userEvent.click(yes);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(item(lists, 2)).toMatchObject({ priceCents: 1290, checked: true }));
    const box = screen.getByRole('checkbox', { name: /Arroz/ });
    expect(box).toHaveFocus();
    // pegos na ordem original (Arroz vinha antes de Feijão)
    expect(names(box.closest('ul') as HTMLElement)).toEqual(['Café', 'Arroz', 'Feijão']);
  });

  it('Esc equivale a "Agora não": não marca e o foco volta ao item', async () => {
    const lists = await open();
    const dialog = await openEditor('Café');
    await userEvent.keyboard('7,99');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    expect(screen.getByRole('alertdialog', { name: 'Marcar Café como pego?' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(item(lists, 4)).toMatchObject({ priceCents: 799, checked: false }));
    expect(screen.getByRole('checkbox', { name: /Café/ })).toHaveFocus();
  });

  it('"Agora não" também não marca; o foco fica preso no diálogo (Tab circula)', async () => {
    const lists = await open();
    const dialog = await openEditor('Café');
    await userEvent.keyboard('3');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    const ask = screen.getByRole('alertdialog');
    await userEvent.tab();
    expect(within(ask).getByRole('button', { name: 'Agora não' })).toHaveFocus();
    await userEvent.tab();
    expect(within(ask).getByRole('button', { name: 'Sim, marcar' })).toHaveFocus();
    await userEvent.click(within(ask).getByRole('button', { name: 'Agora não' }));
    expect(item(lists, 4)?.checked).toBe(false);
  });

  it('item que já estava pego não pergunta', async () => {
    const lists = await open();
    const dialog = await openEditor('Feijão');
    await userEvent.keyboard('9,90');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(item(lists, 3)).toMatchObject({ priceCents: 990, checked: true }));
  });

  it('salvar sem preço não pergunta', async () => {
    await open();
    const dialog = await openEditor('Arroz');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('🎤 no campo de preço', () => {
  it('sem suporte de voz o botão não aparece', async () => {
    await open();
    const dialog = await openEditor('Arroz');
    expect(within(dialog).queryByRole('button', { name: /Falar o preço/ })).not.toBeInTheDocument();
  });

  it('fala "doze e noventa" → 12,90 no campo; nada é salvo até tocar em Salvar', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installFakeSpeech();
    const lists = await open();
    const dialog = await openEditor('Arroz');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' }));
    // primeiro uso: o mesmo aviso do microfone
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a voz' }));
    expect(within(dialog).getByRole('button', { name: 'Parar de ouvir o preço' })).toBeInTheDocument();
    await act(async () => {
      FakeRecognition.last().say('doze e noventa');
    });
    await settle();
    const price = within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement;
    expect(price.value).toBe('12,90');
    expect(within(dialog).getByText('Preço preenchido: R$ 12,90. Confira antes de salvar.')).toBeInTheDocument();
    expect(item(lists, 2)?.priceCents).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar item' }));
    await waitFor(() => expect(item(lists, 2)?.priceCents).toBe(1290));
  });

  it('valor não entendido não muda o campo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installFakeSpeech();
    await open();
    const dialog = await openEditor('Arroz');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      FakeRecognition.last().say('arroz integral');
    });
    await settle();
    expect((within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement).value).toBe('');
    expect(within(dialog).getByText(/Não entendi o valor/)).toBeInTheDocument();
  });

  // Bug v1.2.0: "15.50" falado virava 15. O texto bruto do Chrome Android / Safari iOS vem em
  // algarismos e às vezes em pedaços; o campo tem que mostrar 15,50 em todos os casos.
  const spoken: [string, (rec: FakeRecognition) => void][] = [
    ['"15.50" numa final só', (r) => r.say('15.50')],
    ['Chrome Android fecha "15" antes do "50"', (r) => {
      r.say('15');
      r.say('50');
    }],
    ['Chrome Android repete a frase a cada final ("15", depois "15,50")', (r) => {
      r.say('15');
      r.say('15,50');
    }],
    ['"15:50" (escrito como hora)', (r) => r.say('15:50')],
    ['"R$ 15,50"', (r) => r.say('R$ 15,50')],
    ['Safari: só provisório, sem final', (r) => r.say('15,50', false)],
  ];
  for (const [label, speak] of spoken) {
    it(`campo mostra 15,50 — ${label}`, async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      installFakeSpeech();
      await open();
      const dialog = await openEditor('Arroz');
      await userEvent.click(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' }));
      await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a voz' }));
      const rec = FakeRecognition.last();
      await act(async () => {
        speak(rec);
      });
      if (label.startsWith('Safari')) {
        // sem final, a escuta só para pelo toque (ou pelo silêncio longo)
        await userEvent.click(within(dialog).getByRole('button', { name: 'Parar de ouvir o preço' }));
      } else {
        await settle();
      }
      expect((within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement).value).toBe('15,50');
      expect(within(dialog).getByText('Preço preenchido: R$ 15,50. Confira antes de salvar.')).toBeInTheDocument();
    });
  }

  it('não para na primeira final: espera a pausa para os centavos chegarem', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installFakeSpeech();
    await open();
    const dialog = await openEditor('Arroz');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a voz' }));
    const rec = FakeRecognition.last();
    await act(async () => {
      rec.say('15');
    });
    expect(rec.stopped).toBe(0);
    expect(within(dialog).getByRole('button', { name: 'Parar de ouvir o preço' })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(PRICE_SETTLE_MS - 300);
      rec.say('50');
    });
    expect(rec.stopped).toBe(0);
    await settle();
    expect(rec.stopped).toBe(1);
    expect((within(dialog).getByLabelText('Preço por unidade (R$)') as HTMLInputElement).value).toBe('15,50');
  });

  it('permissão negada mostra mensagem amigável', async () => {
    installFakeSpeech();
    await open();
    const dialog = await openEditor('Arroz');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      FakeRecognition.last().fail('not-allowed');
    });
    expect(
      within(dialog).getByText('O microfone não foi liberado. Libere nas configurações do navegador ou digite o preço.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Falar o preço de Arroz' })).toBeInTheDocument();
  });
});
