import { beforeEach, describe, expect, it } from 'vitest';
import { mockApplyListOps, mockCall, mockListsFetch } from '../api-mock';
import type { ListOp, ListsSnapshot } from '../api-types';
import { ANA_ID, loadDb, resetMockDb, setMockSessionUserId } from '../mock-store';
import { applyOps, daysLeftInTrash, emptySnapshot, MAX_ITEMS_PER_LIST, MAX_LISTS, OpError } from './ops';
import { trashEntries } from './selectors';

// Regras da RPC apply_list_ops (docs/plano-parte-2.md), testadas no aplicador puro e no mock.

const NOW = '2026-12-19T12:00:00.000Z';
const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const S = id(2);
const I = id(3);

function run(s: ListsSnapshot, ops: ListOp[], now = NOW) {
  return applyOps(s, ops, { now });
}

function base(): ListsSnapshot {
  return run(emptySnapshot(), [
    { op: 'list.create', id: L, name: '  Mercado  ', limitCents: 10000 },
    { op: 'section.create', id: S, listId: L, name: 'Limpeza' },
    { op: 'item.create', id: I, listId: L, sectionId: S, name: 'Sabão', quantity: 2, unit: 'un', priceCents: 1000 },
  ]);
}

function errorOf(fn: () => unknown): OpError {
  try {
    fn();
  } catch (e) {
    if (e instanceof OpError) return e;
  }
  throw new Error('esperava OpError');
}

describe('apply_list_ops · criar e idempotência', () => {
  it('cria com nome aparado e posição seguinte', () => {
    const s = base();
    expect(s.lists[0]).toMatchObject({ name: 'Mercado', limitCents: 10000, position: 0, deletedAt: null });
    expect(s.items[0]).toMatchObject({ sectionId: S, checked: false, priceCents: 1000 });
  });

  it('criar de novo o mesmo id não muda nada; apagar o que já foi apagado também não', () => {
    const s = base();
    const again = run(s, [{ op: 'list.create', id: L, name: 'Outro nome' }]);
    expect(again.lists).toEqual(s.lists);
    const del = run(s, [{ op: 'item.delete', id: I }]);
    const del2 = run(del, [{ op: 'item.delete', id: I }], '2026-12-20T00:00:00.000Z');
    expect(del2.items[0]?.deletedAt).toBe(NOW);
  });

  it('tudo ou nada: um erro no meio devolve o opIndex e não aplica nada', () => {
    const s = base();
    const err = errorOf(() =>
      run(s, [
        { op: 'item.update', id: I, checked: true },
        { op: 'item.update', id: I, quantity: 1.5 }, // "un" não aceita decimal
      ]),
    );
    expect(err).toMatchObject({ code: 'invalid_input', opIndex: 1 });
    expect(s.items[0]?.checked).toBe(false);
  });

  it('valida unidade, quantidade, preço, nomes e lotes', () => {
    const s = base();
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, unit: 'litro' as never }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, priceCents: -1 }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, priceCents: 12.5 }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'list.update', id: L, name: 'x'.repeat(61) }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'list.update', id: L, name: '   ' }])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, Array(201).fill({ op: 'trash.empty' }))).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'list.create', id: 'nao-uuid', name: 'x' }])).code).toBe('invalid_input');
    // trocar para kg permite decimal
    expect(run(s, [{ op: 'item.update', id: I, unit: 'kg', quantity: 0.333 }]).items[0]).toMatchObject({ unit: 'kg', quantity: 0.333 });
  });

  it('campo desconhecido e position: null são inválidos; o nome é limpo como no banco', () => {
    const s = base();
    expect(errorOf(() => run(s, [{ op: 'list.update', id: L, cor: 'azul' } as never])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, position: null } as never])).code).toBe('invalid_input');
    expect(errorOf(() => run(s, [{ op: 'list.restore', id: id(77) }])).code).toBe('not_found');
    expect(run(s, [{ op: 'list.delete', id: id(77) }])).toBe(s); // apagar o que não existe: nada
    const named = run(s, [{ op: 'list.update', id: L, name: '  Feira\t de\n\n  sábado  ' }]);
    expect(named.lists[0]?.name).toBe('Feira de sábado');
    // renomear funciona com a lista na lixeira
    const trashed = run(s, [{ op: 'list.delete', id: L }, { op: 'list.update', id: L, name: 'Velha' }]);
    expect(trashed.lists[0]).toMatchObject({ name: 'Velha' });
  });

  it('limitCents: null limpa o limite; sectionId: null tira da sublista', () => {
    const s = run(base(), [
      { op: 'list.update', id: L, limitCents: null },
      { op: 'item.update', id: I, sectionId: null },
    ]);
    expect(s.lists[0]?.limitCents).toBeNull();
    expect(s.items[0]?.sectionId).toBeNull();
  });

  it('não encontra o que não existe; sublista de outra lista é proibida', () => {
    const s = run(base(), [
      { op: 'list.create', id: id(9), name: 'Outra' },
      { op: 'section.create', id: id(10), listId: id(9), name: 'Dela' },
    ]);
    expect(errorOf(() => run(s, [{ op: 'item.update', id: id(99), checked: true }])).code).toBe('not_found');
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, sectionId: id(10) }])).code).toBe('forbidden');
  });
});

describe('apply_list_ops · lixeira', () => {
  it('apagar a sublista leva os itens junto; restaurar devolve só os que foram juntos', () => {
    const I2 = id(4);
    let s = run(base(), [{ op: 'item.create', id: I2, listId: L, sectionId: S, name: 'Esponja', quantity: 1, unit: 'un' }]);
    s = run(s, [{ op: 'item.delete', id: I2 }], '2026-12-18T00:00:00.000Z');
    s = run(s, [{ op: 'section.delete', id: S }]);
    expect(s.items.find((i) => i.id === I)?.deletedAt).toBe(NOW);
    expect(trashEntries(s).map((e) => [e.kind, e.name])).toEqual([
      ['section', 'Limpeza'],
      ['item', 'Esponja'],
    ]);
    s = run(s, [{ op: 'section.restore', id: S }], '2026-12-19T13:00:00.000Z');
    expect(s.items.find((i) => i.id === I)?.deletedAt).toBeNull();
    expect(s.items.find((i) => i.id === I2)?.deletedAt).not.toBeNull();
  });

  it('item restaurado com a sublista na lixeira volta sem sublista', () => {
    let s = run(base(), [{ op: 'item.delete', id: I }], '2026-12-18T00:00:00.000Z');
    s = run(s, [{ op: 'section.delete', id: S }, { op: 'item.restore', id: I }]);
    expect(s.items[0]).toMatchObject({ deletedAt: null, sectionId: null });
  });

  it('lista na lixeira bloqueia sublistas e itens (not_found) até ser restaurada', () => {
    const s = run(base(), [{ op: 'list.delete', id: L }]);
    expect(errorOf(() => run(s, [{ op: 'item.update', id: I, checked: true }])).code).toBe('not_found');
    expect(errorOf(() => run(s, [{ op: 'section.restore', id: S }])).code).toBe('not_found');
    expect(errorOf(() => run(s, [{ op: 'item.create', id: id(5), listId: L, name: 'x', quantity: 1, unit: 'un' }])).code).toBe('not_found');
    const back = run(s, [{ op: 'list.restore', id: L }, { op: 'item.update', id: I, checked: true }]);
    expect(back.items[0]?.checked).toBe(true);
  });

  it('esvaziar apaga de vez tudo o que está na lixeira', () => {
    const s = run(base(), [
      { op: 'list.create', id: id(9), name: 'Velha' },
      { op: 'list.delete', id: id(9) },
      { op: 'item.delete', id: I },
      { op: 'trash.empty' },
    ]);
    expect(s.lists.map((l) => l.name)).toEqual(['Mercado']);
    expect(s.items).toHaveLength(0);
    expect(s.sections).toHaveLength(1);
  });

  it('conta os dias que faltam (30)', () => {
    const t = Date.parse(NOW);
    expect(daysLeftInTrash(NOW, t)).toBe(30);
    expect(daysLeftInTrash(NOW, t + 29.5 * 86_400_000)).toBe(1);
    expect(daysLeftInTrash(NOW, t + 31 * 86_400_000)).toBe(0);
  });
});

describe('apply_list_ops · tetos', () => {
  it(`no máximo ${MAX_LISTS} listas ativas (as da lixeira não contam, mas restaurar respeita o teto)`, () => {
    const ops: ListOp[] = Array.from({ length: MAX_LISTS }, (_, n) => ({ op: 'list.create', id: id(100 + n), name: `L${n}` }));
    let s = run(emptySnapshot(), ops);
    expect(errorOf(() => run(s, [{ op: 'list.create', id: id(999), name: 'Mais uma' }])).code).toBe('limit_reached');
    s = run(s, [{ op: 'list.delete', id: id(100) }, { op: 'list.create', id: id(999), name: 'Mais uma' }]);
    expect(errorOf(() => run(s, [{ op: 'list.restore', id: id(100) }])).code).toBe('limit_reached');
  });

  it(`no máximo ${MAX_ITEMS_PER_LIST} itens por lista, contando a lixeira`, () => {
    const ops: ListOp[] = Array.from({ length: MAX_ITEMS_PER_LIST - 1 }, (_, n) => ({
      op: 'item.create', id: id(1000 + n), listId: L, name: `i${n}`, quantity: 1, unit: 'un',
    }));
    const s = run(run(base(), ops.slice(0, 199)), ops.slice(199));
    const trashed = run(s, [{ op: 'item.delete', id: I }]);
    expect(errorOf(() => run(trashed, [{ op: 'item.create', id: id(5000), listId: L, name: 'x', quantity: 1, unit: 'un' }])).code).toBe('limit_reached');
  });
});

describe('apply_list_ops · finalizar compra', () => {
  it('exige pelo menos 1 item marcado', () => {
    expect(errorOf(() => run(base(), [{ op: 'list.finalize', id: L, purchaseId: id(50), reuse: true }])).code).toBe('nothing_checked');
  });

  it('reaproveitar: grava o retrato, desmarca e zera os preços; repetir não duplica', () => {
    let s = run(base(), [
      { op: 'item.create', id: id(6), listId: L, name: 'Queijo', quantity: 0.333, unit: 'kg', priceCents: 1299 },
      { op: 'item.update', id: I, checked: true },
      { op: 'item.update', id: id(6), checked: true },
    ]);
    s = run(s, [{ op: 'list.finalize', id: L, purchaseId: id(50), reuse: true }]);
    s = run(s, [{ op: 'list.finalize', id: L, purchaseId: id(50), reuse: true }]);
    expect(s.purchases).toHaveLength(1);
    expect(s.purchases[0]).toMatchObject({ listName: 'Mercado', totalCents: 2433, limitCents: 10000, finishedAt: NOW });
    // itens sem sublista primeiro (mesma ordem do banco)
    expect(s.purchases[0]?.items).toEqual([
      { name: 'Queijo', section: null, quantity: 0.333, unit: 'kg', price_cents: 1299, line_cents: 433 },
      { name: 'Sabão', section: 'Limpeza', quantity: 2, unit: 'un', price_cents: 1000, line_cents: 2000 },
    ]);
    expect(s.items.every((i) => !i.checked && i.priceCents === null)).toBe(true);
    expect(s.lists).toHaveLength(1);
  });

  it('encerrar: apaga a lista de vez (sem lixeira); o retrato fica', () => {
    const s = run(base(), [
      { op: 'item.update', id: I, checked: true },
      { op: 'list.finalize', id: L, purchaseId: id(50), reuse: false },
    ]);
    expect(s.lists).toHaveLength(0);
    expect(s.sections).toHaveLength(0);
    expect(s.items).toHaveLength(0);
    expect(s.purchases).toHaveLength(1);
    expect(run(s, [{ op: 'purchase.delete', id: id(50) }]).purchases).toHaveLength(0);
  });
});

describe('modo simulado · RPC e leitura', () => {
  beforeEach(() => {
    resetMockDb();
    setMockSessionUserId(ANA_ID);
  });

  it('ana tem listas de exemplo; o envelope segue o contrato', () => {
    const read = mockListsFetch();
    expect(read.ok && read.data.lists.map((l) => l.name)).toEqual(['Compra do mês', 'Feira de sábado']);
    expect(mockApplyListOps([{ op: 'list.create', id: id(1), name: 'Nova' }])).toEqual({ ok: true, applied: 1 });
    const fail = mockApplyListOps([{ op: 'list.create', id: id(2), name: 'ok' }, { op: 'item.delete', id: 'x' }]);
    expect(fail).toMatchObject({ ok: false, error: { code: 'invalid_input', opIndex: 1 } });
    const after = mockListsFetch();
    expect(after.ok && after.data.lists.some((l) => l.id === id(2))).toBe(false); // nada do lote ficou
  });

  it('sem sessão: forbidden; ids de outro dono: forbidden; o admin não vê as listas da ana', () => {
    setMockSessionUserId(null);
    expect(mockApplyListOps([{ op: 'trash.empty' }])).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    setMockSessionUserId('00000000-0000-4000-8000-000000000001'); // admin
    const read = mockListsFetch();
    expect(read.ok && read.data.lists).toEqual([]);
    const anaList = loadDb().lists[ANA_ID]?.lists[0]?.id ?? '';
    expect(mockApplyListOps([{ op: 'list.create', id: anaList, name: 'roubada' }])).toMatchObject({
      ok: false,
      error: { code: 'forbidden' },
    });
  });

  it('exportar inclui as listas e excluir a conta apaga tudo', async () => {
    const exported = await mockCall<Record<string, unknown>>('account', { action: 'export' });
    expect(exported.ok && Array.isArray(exported.data.lists) && Array.isArray(exported.data.purchases)).toBe(true);
    await mockCall('account', { action: 'delete', password: 'senha-de-teste-123' });
    expect(loadDb().lists[ANA_ID]).toBeUndefined();
  });
});
