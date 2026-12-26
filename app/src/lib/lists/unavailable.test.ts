import { beforeEach, describe, expect, it } from 'vitest';
import { mockApplyListOps, mockListsFetch, mockShareCall } from '../api-mock';
import type { ListItem, ListOp, ListsSnapshot, Purchase, ShareOpenOutput, ShareReadOutput } from '../api-types';
import { ANA_ID, resetMockDb, SAMPLE_LIST_ID, SAMPLE_SHARE_CODE, setMockSessionUserId } from '../mock-store';
import { buildReceipt } from '../receipt/model';
import { receiptText } from '../receipt/text';
import { mapItem } from './backend';
import { cartTotal, estimateTotal } from './money';
import { applyOps, emptySnapshot, OpError } from './ops';
import { estimateWithHistory } from './prices';
import { shoppingOrder, summarize } from './selectors';
import { snapshotFromRead } from '../share/backend';

/*
 * "Não tem no mercado" (0020, item.set_unavailable): o mesmo contrato do banco (docs/api.md) no
 * aplicador puro (tela otimista), no mock e no comprador pelo link; totais, ordem e extrato.
 */

const NOW = '2026-12-25T12:00:00.000Z';
const id = (n: number) => `47000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(2);
const ARROZ = id(3);
const SABAO = id(4);
const PAO = id(5);

const run = (s: ListsSnapshot, ops: ListOp[]) => applyOps(s, ops, { now: NOW });

function base(): ListsSnapshot {
  return run(emptySnapshot(), [
    { op: 'list.create', id: L, name: 'Mercado', limitCents: 10000 },
    { op: 'section.create', id: S, listId: L, name: 'Limpeza' },
    { op: 'item.create', id: ARROZ, listId: L, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: 2500 },
    { op: 'item.create', id: SABAO, listId: L, sectionId: S, name: 'Sabão', quantity: 2, unit: 'un', priceCents: 1000 },
    { op: 'item.create', id: PAO, listId: L, name: 'Pão', quantity: 1, unit: 'un', priceCents: 800 },
  ]);
}

const item = (s: ListsSnapshot, itemId: string) => s.items.find((i) => i.id === itemId) as ListItem;

function errorOf(fn: () => unknown): OpError {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpError) return e;
  }
  throw new Error('não falhou');
}

describe('item.set_unavailable no aplicador (espelho do banco)', () => {
  it('true tira o "pego"; false volta a pendente; repetir o valor não muda nada', () => {
    let s = run(base(), [{ op: 'item.update', id: ARROZ, checked: true }]);
    s = run(s, [{ op: 'item.set_unavailable', id: ARROZ, value: true }]);
    expect(item(s, ARROZ)).toMatchObject({ unavailable: true, checked: false, priceCents: 2500 });
    const again = run(s, [{ op: 'item.set_unavailable', id: ARROZ, value: true }]);
    expect(again).toBe(s); // idempotente: nem updatedAt muda
    s = run(s, [{ op: 'item.set_unavailable', id: ARROZ, value: false }]);
    expect(item(s, ARROZ)).toMatchObject({ unavailable: false, checked: false });
  });

  it('marcar pego (item.update checked:true) limpa o "em falta"; no mesmo lote, o último manda', () => {
    const s = run(base(), [
      { op: 'item.set_unavailable', id: ARROZ, value: true },
      { op: 'item.update', id: ARROZ, checked: true },
    ]);
    expect(item(s, ARROZ)).toMatchObject({ unavailable: false, checked: true });
    // desmarcar não mexe no "em falta"
    const t = run(base(), [{ op: 'item.set_unavailable', id: ARROZ, value: true }, { op: 'item.update', id: ARROZ, checked: false }]);
    expect(item(t, ARROZ)).toMatchObject({ unavailable: true, checked: false });
  });

  it('invalid_input sem value, value não booleano ou campo a mais; not_found para item inexistente ou na lixeira', () => {
    const s = base();
    expect(errorOf(() => run(s, [{ op: 'item.set_unavailable', id: ARROZ } as never])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.set_unavailable', id: ARROZ, value: 'sim' } as never])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.set_unavailable', id: ARROZ, value: true, checked: true } as never])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.set_unavailable', id: id(99), value: true }])).code).toBe('not_found');
    const trashed = run(s, [{ op: 'item.delete', id: ARROZ }]);
    expect(errorOf(() => run(trashed, [{ op: 'item.set_unavailable', id: ARROZ, value: true }])).code).toBe('not_found');
  });

  it('finalizar: o retrato leva pegos e em falta (sem preço); total e preços pagos só dos pegos; reaproveitar zera tudo', () => {
    let s = run(base(), [
      { op: 'item.update', id: SABAO, checked: true },
      { op: 'item.set_unavailable', id: ARROZ, value: true },
    ]);
    s = run(s, [{ op: 'list.finalize', id: L, purchaseId: id(50), reuse: true }]);
    const purchase = s.purchases[0] as Purchase;
    expect(purchase.totalCents).toBe(2000);
    expect(purchase.items).toEqual([
      { name: 'Arroz', section: null, quantity: 1, unit: 'pacote', price_cents: null, line_cents: 0, unavailable: true },
      { name: 'Sabão', section: 'Limpeza', quantity: 2, unit: 'un', price_cents: 1000, line_cents: 2000, unavailable: false },
    ]);
    // Pão (pendente) fica fora do retrato
    expect(purchase.items.map((i) => i.name)).not.toContain('Pão');
    expect((s.pricePoints ?? []).map((p) => p.name)).toEqual(['Sabão']);
    expect(s.items.every((i) => !i.checked && !i.unavailable && i.priceCents === null)).toBe(true);
  });

  it('só itens em falta (nenhum pego) → nothing_checked', () => {
    const s = run(base(), [{ op: 'item.set_unavailable', id: ARROZ, value: true }]);
    expect(errorOf(() => run(s, [{ op: 'list.finalize', id: L, purchaseId: id(51), reuse: true }])).code).toBe('nothing_checked');
  });
});

describe('totais e ordem', () => {
  const s = run(base(), [
    { op: 'item.update', id: PAO, checked: true },
    { op: 'item.set_unavailable', id: ARROZ, value: true },
  ]);
  const items = s.items.filter((i) => i.listId === L);

  it('o item em falta sai do carrinho e da estimativa (com e sem histórico)', () => {
    expect(cartTotal(items)).toBe(800);
    expect(estimateTotal(items)).toBe(800 + 2000); // Pão + Sabão; Arroz (R$ 25) fora
    expect(estimateWithHistory(items, new Map(), null)).toEqual({ cents: 2800, fromHistory: 0 });
    expect(summarize(items)).toMatchObject({ itemCount: 3, checkedCount: 1, unavailableCount: 1, estimateCents: 2800 });
  });

  it('ordem na sublista: a pegar > pegos > em falta (a ordem original fica dentro de cada bloco)', () => {
    const rows = [
      { name: 'a', checked: false, unavailable: true },
      { name: 'b', checked: true, unavailable: false },
      { name: 'c', checked: false, unavailable: false },
      { name: 'd', checked: false },
      { name: 'e', checked: true },
      { name: 'f', checked: false, unavailable: true },
    ];
    expect(shoppingOrder(rows).map((r) => r.name)).toEqual(['c', 'd', 'b', 'e', 'a', 'f']);
  });
});

describe('leitura do servidor', () => {
  it('list_items.unavailable vira o campo do item; o link também traz o campo (ausente = false)', () => {
    expect(mapItem({ id: 'x', list_id: L, name: 'A', quantity: '1', unit: 'un', checked: false, unavailable: true }).unavailable).toBe(true);
    expect(mapItem({ id: 'x', list_id: L, name: 'A', quantity: '1', unit: 'un', checked: false }).unavailable).toBe(false);
    const read = {
      list: { id: L, name: 'M', limitCents: null, marketName: null },
      sections: [],
      items: [
        { id: 'I1', sectionId: null, name: 'A', quantity: 1, unit: 'un', priceCents: null, checked: false, unavailable: true, position: 0, updatedAt: NOW },
        { id: 'I2', sectionId: null, name: 'B', quantity: 1, unit: 'un', priceCents: null, checked: false, position: 1, updatedAt: NOW },
      ],
      expiresAt: NOW,
    };
    const mapped = snapshotFromRead(read);
    expect(mapped?.snapshot.items.map((i) => i.unavailable)).toEqual([true, false]);
  });
});

describe('mock: dono e comprador pelo link', () => {
  beforeEach(() => {
    resetMockDb();
    setMockSessionUserId(ANA_ID);
  });

  const FEIJAO = '32000000-0000-4000-8000-000000000002';
  const TOMATE = '32000000-0000-4000-8000-000000000008'; // outra lista da ana

  it('dono: aplica a op e a leitura traz unavailable (false nos itens antigos)', () => {
    expect(mockApplyListOps([{ op: 'item.set_unavailable', id: FEIJAO, value: true }])).toMatchObject({ ok: true });
    const r = mockListsFetch();
    const items = r.ok ? r.data.items : [];
    expect(items.find((i) => i.id === FEIJAO)?.unavailable).toBe(true);
    expect(items.every((i) => typeof i.unavailable === 'boolean')).toBe(true);
  });

  it('comprador: pode marcar em falta (fica com o apelido); item de outra lista → not_found', async () => {
    const open = (await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, nickname: 'Bia', accept18: true, acceptTerms: true })) as {
      body: { ok: true; data: ShareOpenOutput };
    };
    const token = open.body.data.sessionToken;
    const ops = (list: unknown[]) => mockShareCall({ action: 'ops', sessionToken: token, ops: list }) as Promise<{ status: number }>;
    expect((await ops([{ op: 'item.set_unavailable', id: FEIJAO, value: true }])).status).toBe(200);
    expect((await ops([{ op: 'item.set_unavailable', id: TOMATE, value: true }])).status).toBe(404);
    const read = (await mockShareCall({ action: 'read', sessionToken: token })) as { body: { ok: true; data: ShareReadOutput } };
    expect(read.body.data.items.find((i) => i.id === FEIJAO)?.unavailable).toBe(true);
    const r = mockListsFetch();
    expect(r.ok && r.data.items.find((i) => i.id === FEIJAO)).toMatchObject({ unavailable: true, shopperMarked: true, shopperNickname: 'Bia' });
    expect(SAMPLE_LIST_ID).toBeTruthy();
  });
});

describe('extrato: seção NÃO ENCONTRADOS', () => {
  const purchase: Purchase = {
    id: id(60),
    listName: 'Mercado',
    finishedAt: NOW,
    totalCents: 2000,
    limitCents: null,
    marketId: null,
    marketName: null,
    items: [
      { name: 'Arroz', section: null, quantity: 1, unit: 'pacote', price_cents: null, line_cents: 0, unavailable: true },
      { name: 'Sabão', section: null, quantity: 2, unit: 'un', price_cents: 1000, line_cents: 2000, unavailable: false },
    ],
  };

  it('o modelo separa os não encontrados (sem valor) e não os conta nos itens', () => {
    const receipt = buildReceipt(purchase);
    expect(receipt.missing).toEqual([{ name: 'Arroz', quantityLabel: '1 pacote' }]);
    expect(receipt.groups.flatMap((g) => g.items.map((i) => i.name))).toEqual(['Sabão']);
    expect(receipt.itemCount).toBe(1);
  });

  it('o texto (e a imagem, que usa as mesmas linhas) traz a seção depois do total, sem valor', () => {
    const text = receiptText(buildReceipt(purchase));
    const lines = text.split('\n');
    const at = lines.findIndex((l) => l.startsWith('NÃO ENCONTRADOS'));
    expect(at).toBeGreaterThan(lines.findIndex((l) => l.startsWith('TOTAL')));
    expect(lines[at]).toBe(`NÃO ENCONTRADOS${' '.repeat(32 - 16)}1`);
    expect(lines.slice(at + 1, at + 3)).toEqual(['Arroz', '  1 pacote']);
    expect(text).not.toMatch(/Arroz[\s\S]*R\$ 25/);
  });

  it('compra antiga (sem o campo) não tem a seção', () => {
    const old = { ...purchase, items: purchase.items.slice(1).map(({ unavailable: _u, ...i }) => i) };
    expect(buildReceipt(old).missing).toEqual([]);
    expect(receiptText(buildReceipt(old))).not.toContain('NÃO ENCONTRADOS');
  });
});
