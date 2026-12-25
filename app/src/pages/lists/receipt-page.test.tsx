import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PATHS, purchasePath } from '../../lib/access';
import type { ListOp } from '../../lib/api-types';
import { applyOps, emptySnapshot } from '../../lib/lists/ops';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

const id = (n: number) => `61000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(2);
const P = id(50);

function withPurchase() {
  const ops: ListOp[] = [
    { op: 'list.create', id: L, name: 'Mercado', limitCents: 1000 },
    { op: 'section.create', id: S, listId: L, name: 'Limpeza' },
    { op: 'item.create', id: id(3), listId: L, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 500 },
    { op: 'item.create', id: id(4), listId: L, sectionId: S, name: 'Sabão', quantity: 3, unit: 'un', priceCents: 200 },
    { op: 'item.update', id: id(3), checked: true },
    { op: 'item.update', id: id(4), checked: true },
  ];
  const before = applyOps(emptySnapshot(), ops, { now: '2026-12-19T12:00:00.000Z' });
  return applyOps(before, [{ op: 'list.finalize', id: L, purchaseId: P, reuse: true }], { now: '2026-12-19T15:00:00.000Z' });
}

/** Troca navigator.share/canShare (o afterEach desfaz). */
function stubShare(share?: (data: ShareData) => Promise<void>, canShare?: (data?: ShareData) => boolean) {
  const nav = navigator as Navigator & Record<string, unknown>;
  Object.defineProperty(nav, 'share', { configurable: true, writable: true, value: share });
  Object.defineProperty(nav, 'canShare', { configurable: true, writable: true, value: canShare });
}

afterEach(() => {
  delete (navigator as unknown as Record<string, unknown>).share;
  delete (navigator as unknown as Record<string, unknown>).canShare;
});

describe('Extrato da compra (cupom)', () => {
  it('histórico: cada compra tem "Ver extrato", que abre o cupom com os dados da compra', async () => {
    renderApp(PATHS.history, { profile: ANA, lists: new FakeListsBackend(withPurchase()) });
    const link = await screen.findByRole('link', { name: /Mercado.*Ver extrato/ });
    await userEvent.click(link);
    expect(window.location.pathname + window.location.search).toBe(purchasePath(P));

    const receipt = screen.getByRole('article', { name: 'Extrato da compra · equilibrio.merk' });
    expect(within(receipt).getByText('Lista:').nextElementSibling).toHaveTextContent('Mercado');
    expect(within(receipt).getByText('Mercado:').nextElementSibling).toHaveTextContent('não informado');
    expect(within(receipt).getByText('19/12/2026 12:00')).toHaveAttribute('datetime', '2026-12-19T15:00:00.000Z');
    const items = within(receipt).getByRole('list', { name: 'Itens da compra' });
    expect(within(items).getByRole('list', { name: 'Sem sublista' })).toHaveTextContent('Arroz 1 pacote × R$ 5,00 R$ 5,00');
    expect(within(items).getByRole('list', { name: 'Limpeza' })).toHaveTextContent('Sabão 3 un × R$ 2,00 R$ 6,00');
    expect(items).toHaveTextContent('Subtotal Limpeza R$ 6,00');
    expect(receipt).toHaveTextContent('TOTAL R$ 11,00');
    expect(receipt).toHaveTextContent('Itens 2 itens');
    expect(receipt).toHaveTextContent('Limite R$ 10,00');
    expect(receipt).toHaveTextContent('passou do limite');
    expect(receipt).toHaveTextContent('Obrigado pela preferência!');
  });

  it('sem navigator.share (computador): "Copiar texto" copia o cupom e há o link do WhatsApp', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    renderApp(purchasePath(P), { profile: ANA, lists: new FakeListsBackend(withPurchase()) });
    await screen.findByRole('article', { name: /Extrato da compra/ });
    expect(screen.queryByRole('button', { name: 'Compartilhar extrato' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copiar texto' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    const text = writeText.mock.calls[0]?.[0] as string;
    expect(text).toContain('equilibrio.merk');
    expect(text).toContain('TOTAL                   R$ 11,00');
    expect(await screen.findByText('Copiado para a área de transferência.')).toBeInTheDocument();

    const wa = screen.getByRole('link', { name: 'Enviar pelo WhatsApp (abre em nova aba)' });
    expect(wa).toHaveAttribute('target', '_blank');
    expect(wa).toHaveAttribute('rel', 'noopener noreferrer');
    expect(decodeURIComponent((wa.getAttribute('href') ?? '').replace('https://wa.me/?text=', ''))).toBe('```\n' + text + '\n```');
  });

  it('com navigator.share sem arquivos: compartilha o texto; cancelar não mostra erro', async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>().mockRejectedValueOnce(new DOMException('canceled', 'AbortError')).mockResolvedValue(undefined);
    stubShare(share);
    renderApp(purchasePath(P), { profile: ANA, lists: new FakeListsBackend(withPurchase()) });
    const button = await screen.findByRole('button', { name: 'Compartilhar extrato' });
    expect(screen.queryByRole('button', { name: 'Copiar texto' })).not.toBeInTheDocument();

    await userEvent.click(button);
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Não foi possível/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copiar texto' })).not.toBeInTheDocument();

    await userEvent.click(button);
    expect(await screen.findByText('Extrato compartilhado.')).toBeInTheDocument();
    const data = share.mock.calls[1]?.[0] as ShareData;
    expect(data.title).toBe('Extrato · Mercado');
    expect(data.text).toContain('TOTAL                   R$ 11,00');
    expect(data.files).toBeUndefined();
  });

  it('falha no compartilhamento oferece "Copiar texto" e WhatsApp', async () => {
    stubShare(vi.fn().mockRejectedValue(new DOMException('no activation', 'NotAllowedError')));
    renderApp(purchasePath(P), { profile: ANA, lists: new FakeListsBackend(withPurchase()) });
    await userEvent.click(await screen.findByRole('button', { name: 'Compartilhar extrato' }));
    expect(await screen.findByText(/Não foi possível abrir o compartilhamento/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copiar texto' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Enviar pelo WhatsApp/ })).toBeInTheDocument();
  });
});
