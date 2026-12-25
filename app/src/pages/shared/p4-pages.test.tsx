import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPath } from '../../lib/access';
import { mockApplyListOps, mockShareStatus } from '../../lib/api-mock';
import type { ListsSnapshot } from '../../lib/api-types';
import { emptySnapshot } from '../../lib/lists/ops';
import { ANA_ID, loadDb, resetMockDb, SAMPLE_LIST_ID, SAMPLE_SHARE_CODE, setMockSessionUserId } from '../../lib/mock-store';
import { captureShareCode, forgetShareCode, SHARE_SESSION_KEY, SHOPPER_KEYS } from '../../lib/share/session';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

const sentBodies: Record<string, unknown>[] = [];
// Quem recebe o link fala com a função `share`: nos testes, a simulada (mesmas regras).
vi.mock('../../lib/share/client', async () => {
  const { mockShareCall } = await import('../../lib/api-mock');
  return {
    callShare: async (body: Record<string, unknown>) => {
      sentBodies.push(JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
      if (navigator.onLine === false) return { kind: 'network' };
      const r = await mockShareCall(body);
      if (r.body.ok) return { kind: 'ok', data: r.body.data };
      return { kind: 'error', status: r.status, code: r.body.error.code, message: r.body.error.message, opIndex: r.body.error.opIndex ?? null };
    },
  };
});

const id = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);

function ownerSnapshot(): ListsSnapshot {
  const at = '2026-12-20T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    items: [
      { ...row, id: id(2), listId: L, sectionId: null, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 2290, checked: true, position: 0, shopperMarked: true, shopperNickname: 'Maria' },
      { ...row, id: id(3), listId: L, sectionId: null, name: 'Feijão', quantity: 1, unit: 'pacote', priceCents: null, checked: false, position: 1, shopperMarked: true, shopperNickname: null },
      { ...row, id: id(4), listId: L, sectionId: null, name: 'Sal', quantity: 1, unit: 'un', priceCents: null, checked: false, position: 2 },
    ],
  };
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  localStorage.clear();
  forgetShareCode();
  resetMockDb();
});
afterEach(() => {
  vi.useRealTimers();
  setOnline(true);
});

describe('dono: marcas e painel Compartilhar', () => {
  it('D6: o item alterado pelo link mostra "alterado por <apelido>" ou "alterado pelo comprador"', async () => {
    renderApp(listPath(L), { profile: ANA, lists: new FakeListsBackend(ownerSnapshot()) });
    await screen.findByRole('heading', { name: 'Mercado', level: 1 });
    const marks = screen.getAllByTestId('shopper-mark').map((m) => m.textContent);
    // O item pego (Maria) fica embaixo dos não pegos.
    expect(marks).toEqual(['alterado pelo comprador', 'alterado por Maria']);
  });

  it('gera o link (só uma vez na tela, nunca no aparelho), mostra aparelhos, e cancela com confirmação', async () => {
    const lists = new FakeListsBackend(ownerSnapshot());
    renderApp(listPath(L), { profile: ANA, lists });
    expect(await screen.findByTestId('share-status')).toHaveTextContent('Esta lista ainda não tem link.');
    await userEvent.click(screen.getByRole('button', { name: 'Compartilhar' }));
    const panel = screen.getByRole('region', { name: 'Compartilhar a lista' });
    expect(within(panel).getByText('Quem tiver o link pode ver e alterar esta lista')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Gerar link' }));
    const field = await within(panel).findByLabelText('Link da lista');
    const url = (field as HTMLInputElement).value;
    expect(url).toMatch(/^http:\/\/[^/]+\/compartilhada#c=codigo-de-teste-0+1$/);
    expect(lists.shareCalls).toEqual([{ op: 'share.create', id: expect.any(String), listId: L }]);
    expect(within(panel).getByRole('button', { name: 'Copiar link' })).toBeInTheDocument();
    expect(within(panel).getByText(/O link aparece só agora/)).toBeInTheDocument();
    expect(screen.getByTestId('share-status')).toHaveTextContent(/Link ativo\. Vale até \d\d\/\d\d\/\d{4}/);
    expect(within(panel).getByText('Aparelhos que abriram (0 de 5)')).toBeInTheDocument();
    // o código nunca vai para o aparelho
    const code = url.split('#c=')[1] ?? '';
    expect(Object.values({ ...localStorage }).join('')).not.toContain(code);
    // fechar e abrir: o código sumiu
    await userEvent.click(screen.getByRole('button', { name: 'Fechar compartilhamento' }));
    await userEvent.click(screen.getByRole('button', { name: 'Compartilhar' }));
    expect(within(panel).queryByLabelText('Link da lista')).not.toBeInTheDocument();
    // cancelar
    await userEvent.click(within(panel).getByRole('button', { name: 'Cancelar link' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Sim, cancelar o link' }));
    await waitFor(() => expect(screen.getByTestId('share-status')).toHaveTextContent(/O último link foi cancelado em .* e não vale mais\./));
    expect(lists.shareCalls.at(-1)).toEqual({ op: 'share.cancel', listId: L });
    expect(within(panel).getByRole('button', { name: 'Gerar link' })).toBeInTheDocument();
  });

  it('sem internet não gera; com alterações na fila, envia antes de gerar (a lista pode não existir no servidor)', async () => {
    const lists = new FakeListsBackend(ownerSnapshot());
    renderApp(listPath(L), { profile: ANA, lists });
    expect(await screen.findByTestId('share-status')).toHaveTextContent('Esta lista ainda não tem link.');
    await userEvent.click(screen.getByRole('button', { name: 'Compartilhar' }));
    const panel = screen.getByRole('region', { name: 'Compartilhar a lista' });
    setOnline(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Sal/ })); // fica na fila
    expect(within(panel).getByRole('button', { name: 'Gerar link' })).toBeDisabled();
    expect(within(panel).getByText('Para gerar ou cancelar o link é preciso estar com internet.')).toBeInTheDocument();
    setOnline(true);
    window.dispatchEvent(new Event('online'));
    await userEvent.click(within(panel).getByRole('button', { name: 'Gerar link' }));
    await within(panel).findByLabelText('Link da lista');
    expect(lists.sent.flat()).toContainEqual({ op: 'item.update', id: id(4), checked: true });
    expect(lists.shareCalls).toHaveLength(1);
  });

  it('D7: com o link ativo, relê a lista a cada 10 s e a marca nova aparece', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = new FakeListsBackend(ownerSnapshot());
    lists.share = { id: id(9), status: 'active', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: new Date().toISOString(), cancelledAt: null, expiredAt: null, sessions: 1, devices: [{ nickname: 'Maria', createdAt: new Date().toISOString(), lastSeenAt: new Date().toISOString() }] };
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByRole('heading', { name: 'Mercado', level: 1 });
    await waitFor(() => expect(screen.getByTestId('share-status')).toHaveTextContent('Link ativo'));
    expect(screen.getAllByTestId('shopper-mark')).toHaveLength(2);
    lists.snapshot = { ...lists.snapshot, items: lists.snapshot.items.map((i) => (i.id === id(4) ? { ...i, checked: true, shopperMarked: true, shopperNickname: 'Maria' } : i)) };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await waitFor(() => expect(screen.getAllByTestId('shopper-mark')).toHaveLength(3));
    expect(screen.getByRole('checkbox', { name: /Sal/ })).toBeChecked();
  });
});

describe('comprador: /compartilhada', () => {
  function openLink(code: string = SAMPLE_SHARE_CODE) {
    window.history.replaceState(null, '', `/compartilhada#c=${code}`);
    captureShareCode();
    expect(window.location.hash).toBe(''); // o fragmento sai da barra
    renderApp('/compartilhada');
  }

  async function accept(nickname?: string) {
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    if (nickname) await userEvent.type(screen.getByLabelText('Apelido (opcional)'), nickname);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
  }

  it('mostra o aviso-comprador-link (texto exato) e exige 18+; abre a lista enxuta, sem o que é só do dono', async () => {
    openLink();
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    const form = screen.getByRole('form', { name: 'Você recebeu uma lista de compras' });
    for (const text of [
      'Com este link você pode ver e alterar esta lista: marcar itens, colocar preços, mudar quantidades, incluir e remover itens. Suas alterações ficam marcadas e quem enviou a lista vê tudo na hora.',
      'Não é preciso criar conta. O apelido é opcional — não use seu nome completo.',
      'Os valores são apenas um cálculo com os preços informados. Confira sempre no caixa.',
      'O link vale por 7 dias ou até a compra ser finalizada.',
      'Uso permitido só para maiores de 18 anos.',
    ]) {
      expect(within(form).getByText(text)).toBeInTheDocument();
    }
    expect(form).toHaveTextContent('Ao continuar, você concorda com os Termos de Uso e a Política de Privacidade.');
    expect(within(form).getByRole('link', { name: 'Termos de Uso' })).toHaveAttribute('href', '/termos');
    expect(within(form).getByRole('link', { name: 'Fale com o administrador' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Confirme que você tem 18 anos ou mais para continuar.')).toBeInTheDocument();
    await accept('Bia');
    expect(screen.getByText(/Quando terminar, avise quem enviou a lista para finalizar a compra\./)).toBeInTheDocument();
    expect(screen.getByTestId('shared-market')).toHaveTextContent('Mercado: Mercado Bom Preço');
    for (const ownerOnly of ['Finalizar compra', 'Compartilhar', 'Criar sublista', 'Editar nome, limite e mercado']) {
      expect(screen.queryByRole('button', { name: ownerOnly })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: 'Comparar mercados' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Renomear sublista/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('shopper-mark')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fale com o administrador' })).toHaveAttribute('href', '/fale-conosco');
    // a sessão fica numa chave própria; o código não fica no aparelho
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toContain('"nickname":"Bia"');
    // (o "banco" simulado guarda o código de exemplo; fora dele, nada no aparelho tem o código)
    const device = Object.entries({ ...localStorage }).filter(([key]) => key !== 'equilibrio-merk-mock-db');
    expect(device.map(([, v]) => v).join('')).not.toContain(SAMPLE_SHARE_CODE);
    setMockSessionUserId(ANA_ID);
    const status = mockShareStatus(SAMPLE_LIST_ID);
    expect(status.ok && status.data?.devices.map((d) => d.nickname)).toEqual(['Maria', 'Bia']);
  });

  it('marcar e pôr preço chegam ao dono com a marca do apelido (pela fila do comprador)', async () => {
    openLink();
    await accept('Bia');
    await userEvent.click(screen.getByRole('checkbox', { name: /Feijão carioca/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Editar Esponja' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Esponja' }));
    await userEvent.type(editor.getByLabelText('Preço por unidade (R$)'), '3,49');
    await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
    await waitFor(
      () => {
        const items = loadDb().lists[ANA_ID]?.items ?? [];
        expect(items.find((i) => i.name === 'Feijão carioca 1 kg')).toMatchObject({ checked: true, shopperMarked: true, shopperNickname: 'Bia' });
        expect(items.find((i) => i.name === 'Esponja')).toMatchObject({ priceCents: 349, shopperNickname: 'Bia' });
      },
      { timeout: 4000 },
    );
  });

  it('o dono cancela: a próxima alteração encontra o link morto, a fila é apagada e a tela avisa', async () => {
    openLink();
    await accept();
    setMockSessionUserId(ANA_ID);
    expect(mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never])).toMatchObject({ ok: true, applied: 1 });
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    expect(await screen.findByText('Este link não vale mais', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByText(/^O link foi cancelado ou expirou\./)).toBeInTheDocument();
    expect(screen.getByText(/A alteração que ainda não tinha sido enviada foi descartada\./)).toBeInTheDocument();
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toBeNull();
    expect(localStorage.getItem(SHOPPER_KEYS.queue)).toBeNull();
    expect(loadDb().lists[ANA_ID]?.items.find((i) => i.name === 'Ovos')?.checked).toBe(false);
  });

  it('"Sair desta lista" apaga a sessão no servidor e no aparelho (libera a vaga)', async () => {
    openLink();
    await accept('Bia');
    expect(loadDb().shareSessions).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Sair desta lista' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, sair desta lista' }));
    expect(await screen.findByText('Você saiu desta lista')).toBeInTheDocument();
    expect(loadDb().shareSessions).toHaveLength(1);
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toBeNull();
  });

  it('link que não vale, malformado, cheio ou ausente: mensagens claras', async () => {
    openLink('A'.repeat(43));
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Este link não vale mais')).toBeInTheDocument();
  });

  it('código malformado e rota sem código', async () => {
    openLink('curto');
    expect(await screen.findByText('Este link não vale mais')).toBeInTheDocument();
    expect(screen.getByText(/está incompleto/)).toBeInTheDocument();
  });

  it('sem código nem sessão: pede o link recebido', async () => {
    renderApp('/compartilhada');
    expect(await screen.findByText('Para abrir uma lista compartilhada, use o link que você recebeu.')).toBeInTheDocument();
  });

  it('6º aparelho: "já foi aberto em muitos aparelhos"', async () => {
    const db = loadDb();
    for (let n = 0; n < 4; n++) {
      db.shareSessions?.push({ id: id(100 + n), linkId: db.shareLinks?.[0]?.id ?? '', token: `token-de-teste-numero-${n}-xxxxxxxx`, nickname: null, createdAt: '2026-12-20T10:00:00Z', lastSeenAt: '2026-12-20T10:00:00Z' });
    }
    localStorage.setItem('equilibrio-merk-mock-db', JSON.stringify(db));
    openLink();
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText(/Este link já foi aberto em muitos aparelhos/)).toBeInTheDocument();
  });
  it('QA-40: na fila do comprador, o nome vai limpo (sem \\u0000 nem surrogate solto) e o apelido sem marcas de direção', async () => {
    await openLink(SAMPLE_SHARE_CODE);
    await accept('Bi\u202ea');
    expect(loadDb().shareSessions?.at(-1)?.nickname).toBe('Bia');
    fireEvent.change(screen.getByRole('combobox', { name: 'Adicionar item' }), { target: { value: 'Lei\u0000te \ud800' } });
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => {
      const items = loadDb().lists?.[ANA_ID]?.items ?? [];
      expect(items.some((i) => i.name === 'Lei te')).toBe(true);
    }, { timeout: 4000 });
    // o que saiu do aparelho já ia limpo (não depende da limpeza do servidor)
    const sentNames = sentBodies.flatMap((b) => (b.action === 'ops' ? (b.ops as { name?: string }[]) : [])).map((op) => op.name);
    expect(sentNames).toContain('Lei te');
    expect(sentBodies.find((b) => b.action === 'open' && b.nickname)?.nickname).toBe('Bia');
  });
});

describe('QA-39/QA-40: nomes isolados e limpos', () => {
  it('QA-39: o apelido e o nome do item aparecem isolados (<bdi>) na marca e na linha', async () => {
    const lists = new FakeListsBackend(ownerSnapshot());
    lists.snapshot = {
      ...lists.snapshot,
      items: lists.snapshot.items.map((i) => (i.id === id(2) ? { ...i, name: 'Arroz\u202e 5kg', shopperNickname: 'Ana\u061cMaria' } : i)),
    };
    renderApp(listPath(L), { profile: ANA, lists });
    await screen.findAllByTestId('shopper-mark');
    const mark = screen.getByRole('checkbox', { name: /Arroz/ }).closest('li')?.querySelector<HTMLElement>('[data-testid="shopper-mark"]');
    if (!mark) throw new Error('sem marca');
    expect(mark.querySelector('bdi')?.textContent).toBe('Ana\u061cMaria');
    expect(mark.textContent).toBe('alterado por Ana\u061cMaria');
    const row = screen.getByRole('checkbox', { name: /Arroz/ }).closest('li');
    expect(row?.querySelector('.item__name bdi')?.textContent).toBe('Arroz\u202e 5kg');
  });

});
