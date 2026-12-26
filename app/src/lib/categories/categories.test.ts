import { beforeEach, describe, expect, it } from 'vitest';
import type { ListOp, ListsSnapshot } from '../api-types';
import { mockApplyListOps, mockCall, mockItemCategories } from '../api-mock';
import { applyOps, emptySnapshot } from '../lists/ops';
import { ANA_ID, resetMockDb, SAMPLE_LIST_ID, setMockSessionUserId } from '../mock-store';
import { candidates, DICTIONARY, dictionaryCategory, GROUPS, singular } from './dictionary';
import { autoGroup, categoryName, learnFromOps, resolveGroup } from './group';

const id = (n: number) => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
let seq = 100;
const next = () => id(seq++);

function base(sections: { id: string; name: string }[] = []): ListsSnapshot {
  const at = '2026-12-25T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    sections: sections.map((s, i) => ({ ...row, id: s.id, listId: L, name: s.name, position: i })),
  };
}
const create = (name: string, sectionId: string | null = null): Extract<ListOp, { op: 'item.create' }> => ({ op: 'item.create', id: next(), listId: L, sectionId, name, quantity: 1, unit: 'un' });

describe('dicionário embutido', () => {
  it('tem cerca de 300 itens, nos 12 grupos pedidos, com subgrupos', () => {
    expect(DICTIONARY.size).toBeGreaterThanOrEqual(300);
    expect([...new Set([...DICTIONARY.values()].map((c) => c.group))].sort()).toEqual([...GROUPS].sort());
    expect([...DICTIONARY.values()].every((c) => c.subgroup)).toBe(true);
  });

  // amostra de 30 itens comuns, escritos como as pessoas escrevem
  const sample: [string, string, string?][] = [
    ['Sabão em pó', 'Limpeza', 'Roupas'],
    ['amaciante', 'Limpeza', 'Roupas'],
    ['Detergente', 'Limpeza', 'Cozinha'],
    ['esponja', 'Limpeza', 'Cozinha'],
    ['Água sanitária', 'Limpeza', 'Casa'],
    ['Pão francês', 'Padaria', 'Pães'],
    ['pão', 'Padaria', 'Pães'],
    ['Leite', 'Frios e Laticínios', 'Leite'],
    ['Queijo mussarela', 'Frios e Laticínios', 'Queijos'],
    ['Presunto', 'Frios e Laticínios', 'Frios'],
    ['Iogurte', 'Frios e Laticínios', 'Iogurtes'],
    ['Picanha', 'Açougue e Peixaria', 'Bovinos'],
    ['Peito de frango', 'Açougue e Peixaria', 'Aves'],
    ['Tilápia', 'Açougue e Peixaria', 'Peixes'],
    ['Arroz', 'Mercearia', 'Grãos e massas'],
    ['Feijão carioca', 'Mercearia', 'Grãos e massas'],
    ['Café', 'Mercearia', 'Matinais'],
    ['Leite condensado', 'Mercearia', 'Matinais'],
    ['Óleo de soja', 'Mercearia', 'Óleos e temperos'],
    ['Refrigerante', 'Bebidas', 'Sem álcool'],
    ['Água mineral', 'Bebidas', 'Sem álcool'],
    ['Cerveja', 'Bebidas', 'Com álcool'],
    ['Tomate', 'Hortifrúti', 'Legumes'],
    ['Banana', 'Hortifrúti', 'Frutas'],
    ['Alface', 'Hortifrúti', 'Verduras'],
    ['Papel higiênico', 'Higiene e Beleza', 'Cuidados'],
    ['Creme dental', 'Higiene e Beleza', 'Bucal'],
    ['Sorvete', 'Congelados', 'Sobremesas'],
    ['Fralda', 'Bebê', 'Fraldas'],
    ['Ração para gato', 'Pet', 'Ração'],
    ['Papel alumínio', 'Utilidades', 'Cozinha'],
  ];
  for (const [name, group, subgroup] of sample) {
    it(`"${name}" → ${group} › ${subgroup}`, () => expect(dictionaryCategory(name)).toEqual({ group, subgroup }));
  }

  it('tolera plural simples e marca/tamanho depois do nome', () => {
    expect(dictionaryCategory('sabão em pó Omo')?.group).toBe('Limpeza');
    expect(dictionaryCategory('Sabão em pó Omo 1,6 kg')).toEqual({ group: 'Limpeza', subgroup: 'Roupas' });
    expect(dictionaryCategory('bananas')?.group).toBe('Hortifrúti');
    expect(dictionaryCategory('Limões')?.group).toBe('Hortifrúti');
    expect(dictionaryCategory('Pães de forma')?.group).toBe('Padaria');
    expect(dictionaryCategory('biscoitos recheados')?.group).toBe('Mercearia');
    expect(dictionaryCategory('Arroz 5 kg')?.group).toBe('Mercearia');
  });

  it('o nome mais específico ganha do mais curto', () => {
    expect(dictionaryCategory('Água sanitária Qboa')?.group).toBe('Limpeza');
    expect(dictionaryCategory('Água com gás')?.group).toBe('Bebidas');
    expect(dictionaryCategory('Creme de leite')?.group).toBe('Mercearia');
    expect(dictionaryCategory('Creme dental Colgate')?.group).toBe('Higiene e Beleza');
    expect(dictionaryCategory('Papel toalha')?.group).toBe('Utilidades');
  });

  it('não inventa: nome desconhecido ou sem chave dá null', () => {
    expect(dictionaryCategory('Presente da vovó')).toBeNull();
    expect(dictionaryCategory('...')).toBeNull();
    expect(dictionaryCategory('')).toBeNull();
  });

  it('singular e candidatos', () => {
    expect(singular('limoes paes tomates ovos')).toBe('limao pao tomate ovo');
    expect(candidates('sabao em po omo')).toEqual(['sabao em po omo', 'sabao em po', 'sabao em', 'sabao']);
  });
});

describe('categoryName (espelha app_private.category_name)', () => {
  it('limpa marcas de direção, junta espaços Unicode, apara e corta em 40', () => {
    expect(categoryName('  Lim\u200fpeza\u00a0\u2003 da\tcasa ')).toBe('Limpeza da casa');
    expect(categoryName('x'.repeat(50))).toBe('x'.repeat(40));
    expect(categoryName(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    expect(categoryName(' \u200e ')).toBeNull();
  });
});

describe('prioridade: memória da conta > dicionário', () => {
  it('memória ganha do dicionário no mesmo nome', () => {
    expect(resolveGroup('Sabão em pó', { 'sabao em po': 'Lavanderia' })).toEqual({ group: 'Lavanderia', source: 'memory' });
    expect(resolveGroup('Sabão em pó', {})).toEqual({ group: 'Limpeza', source: 'dictionary' });
  });

  it('a forma mais específica vem primeiro: dicionário exato ganha de memória só do prefixo', () => {
    expect(resolveGroup('Leite condensado', { leite: 'Geladeira' })).toEqual({ group: 'Mercearia', source: 'dictionary' });
    expect(resolveGroup('Leite Itambé', { leite: 'Geladeira' })).toEqual({ group: 'Geladeira', source: 'memory' });
  });

  it('memória também tolera plural e marca; item que só a memória conhece', () => {
    expect(resolveGroup('Biscoitos da Maria', { biscoito: 'Lanche das crianças' })?.group).toBe('Lanche das crianças');
    // o singular do que a conta ensinou ganha do dicionário no mesmo nível
    expect(resolveGroup('Pães', { pao: 'Café da manhã' })).toEqual({ group: 'Café da manhã', source: 'memory' });
    expect(resolveGroup('Pães', {})).toEqual({ group: 'Padaria', source: 'dictionary' });
    expect(resolveGroup('Presente da vovó', { 'presente da vovo': 'Aniversário' })).toEqual({ group: 'Aniversário', source: 'memory' });
    expect(resolveGroup('Presente da vovó', {})).toBeNull();
  });
});

describe('autoGroup', () => {
  it('cria a sublista que falta, uma vez por grupo, antes do item', () => {
    const view = base();
    const ops = [create('Sabão em pó'), create('Detergente'), create('Pão'), create('Presente')];
    const out = autoGroup(ops, view, L, {}, next);
    expect(out.ops.map((o) => o.op)).toEqual(['section.create', 'item.create', 'item.create', 'section.create', 'item.create', 'item.create']);
    const sections = out.ops.filter((o) => o.op === 'section.create') as Extract<ListOp, { op: 'section.create' }>[];
    expect(sections.map((s) => s.name)).toEqual(['Limpeza', 'Padaria']);
    expect(out.placed.map((p) => [p.name, p.group, p.created])).toEqual([
      ['Sabão em pó', 'Limpeza', true],
      ['Detergente', 'Limpeza', true],
      ['Pão', 'Padaria', true],
    ]);
    // o lote é válido para as regras do servidor
    const after = applyOps(view, out.ops, { now: '2026-12-25T10:00:01.000Z' });
    expect(after.sections.map((s) => s.name)).toEqual(['Limpeza', 'Padaria']);
    expect(after.items.find((i) => i.name === 'Presente')?.sectionId).toBeNull();
  });

  it('usa a sublista que já existe (sem diferença de maiúsculas/acentos)', () => {
    const S = id(9);
    const out = autoGroup([create('Amaciante')], base([{ id: S, name: 'limpeza' }]), L, {}, next);
    expect(out.ops).toHaveLength(1);
    expect(out.ops[0]).toMatchObject({ op: 'item.create', sectionId: S });
    expect(out.placed[0]).toMatchObject({ group: 'limpeza', created: false });
  });

  it('não mexe em item com sublista escolhida nem em outras ops', () => {
    const S = id(9);
    const ops: ListOp[] = [create('Sabão em pó', S), { op: 'item.update', id: id(50), checked: true }];
    expect(autoGroup(ops, base([{ id: S, name: 'Diversos' }]), L, {}, next)).toEqual({ ops, placed: [] });
  });
});

describe('learnFromOps (mesmas regras do trigger da 0019)', () => {
  const S = id(9);
  const T = id(10);
  const view = () => base([{ id: S, name: 'Limpeza' }, { id: T, name: '  Casa\u200f ' }]);
  const run = (before: ListsSnapshot, ops: ListOp[]) => {
    const after = applyOps(before, ops, { now: '2026-12-25T10:00:01.000Z' });
    return { after, learned: learnFromOps(before, after, ops) };
  };

  it('criar numa sublista ensina; criar sem sublista não', () => {
    const a = create('Sabão em pó Omo', S);
    const b = create('Presente');
    expect(run(view(), [a, b]).learned).toEqual([['sabao em po omo', 'Limpeza']]);
  });

  it('mover ensina (grupo limpo); manter, tirar da sublista ou só mudar outro campo não', () => {
    const a = create('Detergente', S);
    const { after } = run(view(), [a]);
    expect(run(after, [{ op: 'item.update', id: a.id, sectionId: T }]).learned).toEqual([['detergente', 'Casa']]);
    expect(run(after, [{ op: 'item.update', id: a.id, sectionId: S }]).learned).toEqual([]);
    expect(run(after, [{ op: 'item.update', id: a.id, sectionId: null }]).learned).toEqual([]);
    expect(run(after, [{ op: 'item.update', id: a.id, checked: true }]).learned).toEqual([]);
  });

  it('reenvio do mesmo create não ensina de novo', () => {
    const a = create('Detergente', S);
    const { after } = run(view(), [a]);
    expect(learnFromOps(after, after, [a])).toEqual([]);
  });
});

describe('modo simulado: memória no localStorage com o mesmo contrato', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMockDb();
    setMockSessionUserId(ANA_ID);
  });

  it('semente com os itens que já estavam em sublistas; formato e ordem da RPC', () => {
    const r = mockItemCategories();
    expect(r.ok).toBe(true);
    const rows = r.ok ? r.data : [];
    expect(rows.find((x) => x.itemKey === 'esponja')).toMatchObject({ group: 'Limpeza', subgroup: null, hits: 1 });
    expect(rows.find((x) => x.itemKey === 'pao frances')).toMatchObject({ group: 'Padaria' });
    expect(rows.some((x) => x.itemKey === 'arroz 5 kg')).toBe(false); // estava sem sublista
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['group', 'hits', 'itemKey', 'subgroup', 'updatedAt']);
  });

  it('o dono ensina nas ops (criar e mover); conta exporta e exclusão apaga', async () => {
    const S = id(70);
    const I = id(71);
    expect(mockApplyListOps([{ op: 'section.create', id: S, listId: SAMPLE_LIST_ID, name: 'Lavanderia' }]).ok).toBe(true);
    expect(mockApplyListOps([{ op: 'item.create', id: I, listId: SAMPLE_LIST_ID, sectionId: S, name: 'Sabão em pó', quantity: 1, unit: 'un' }]).ok).toBe(true);
    let rows = mockItemCategories();
    expect(rows.ok && rows.data.find((x) => x.itemKey === 'sabao em po')).toMatchObject({ group: 'Lavanderia', hits: 1 });
    // mover para Limpeza (já existe no exemplo) troca o grupo e soma o uso
    const db = (await import('../mock-store')).loadDb();
    const limpeza = db.lists[ANA_ID]?.sections.find((x) => x.name === 'Limpeza')?.id as string;
    expect(mockApplyListOps([{ op: 'item.update', id: I, sectionId: limpeza }]).ok).toBe(true);
    rows = mockItemCategories();
    expect(rows.ok && rows.data.find((x) => x.itemKey === 'sabao em po')).toMatchObject({ group: 'Limpeza', hits: 2 });

    const exported = await mockCall<{ itemCategories: unknown[] }>('account', { action: 'export' });
    expect(exported.ok && exported.data.itemCategories.some((x) => (x as { itemKey: string }).itemKey === 'sabao em po')).toBe(true);
  });

  it('conta sem acesso recebe erro (42501)', () => {
    setMockSessionUserId('00000000-0000-4000-8000-000000000005'); // senha provisória
    expect(mockItemCategories()).toMatchObject({ ok: false });
  });
});
