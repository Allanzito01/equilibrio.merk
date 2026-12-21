import { describe, expect, it } from 'vitest';
import type { ListItem } from '../api-types';
import { mergeDuplicates, parseSpeech, planVoiceOps, resolveVoiceUndo, summarize, VOICE_MAX_ITEMS } from './parse';

type Row = [string, string];

/** Frase falada → resumo esperado (D4/D5). Pelo menos 60 frases reais (D9). */
const PHRASES: Row[] = [
  // exemplos do plano
  ['dois quilos de arroz, um pacote de café e três leites', 'Arroz 2 kg · Café 1 pacote · Leites 3 un'],
  ['meio quilo de presunto', 'Presunto 0,5 kg'],
  ['uma dúzia de ovos', 'Ovos 1 dúzia'],
  // números por extenso
  ['um quilo de feijão', 'Feijão 1 kg'],
  ['duas caixas de leite', 'Leite 2 caixa'],
  ['três pacotes de macarrão', 'Macarrão 3 pacote'],
  ['quatro bandejas de frango', 'Frango 4 bandeja'],
  ['cinco limões', 'Limões 5 un'],
  ['seis bananas', 'Bananas 6 un'],
  ['sete pães', 'Pães 7 un'],
  ['oito iogurtes', 'Iogurtes 8 un'],
  ['nove maçãs', 'Maçãs 9 un'],
  ['dez ovos', 'Ovos 10 un'],
  ['onze laranjas', 'Laranjas 11 un'],
  ['doze pães de queijo', 'Pães de queijo 12 un'],
  ['quinze salsichas', 'Salsichas 15 un'],
  ['dezesseis biscoitos', 'Biscoitos 16 un'],
  ['vinte pãezinhos', 'Pãezinhos 20 un'],
  ['vinte e cinco ovos', 'Ovos 25 un'],
  ['trinta e duas latas de refrigerante', 'Latas de refrigerante 32 un'],
  ['cem gramas de presunto', 'Presunto 100 g'],
  ['catorze tomates', 'Tomates 14 un'],
  ['quatorze tomates', 'Tomates 14 un'],
  // meio, meia, "e meio"
  ['meia dúzia de ovos', 'Ovos 6 un'],
  ['um quilo e meio de carne', 'Carne 1,5 kg'],
  ['dois quilos e meio de batata', 'Batata 2,5 kg'],
  ['um e meio quilo de picanha', 'Picanha 1,5 kg'],
  ['um litro e meio de suco', 'Suco 1,5 L'],
  ['meio litro de creme de leite', 'Creme de leite 0,5 L'],
  ['dúzia de bananas', 'Bananas 1 dúzia'],
  ['duas dúzias de ovos', 'Ovos 2 dúzia'],
  // dígitos, vírgula e ponto
  ['2 kg de arroz', 'Arroz 2 kg'],
  ['1,5 kg de carne moída', 'Carne moída 1,5 kg'],
  ['1.5 kg de carne moída', 'Carne moída 1,5 kg'],
  ['500 gramas de queijo', 'Queijo 500 g'],
  ['500g de queijo', 'Queijo 500 g'],
  ['2kg de açúcar', 'Açúcar 2 kg'],
  ['350 ml de leite de coco', 'Leite de coco 350 ml'],
  ['0,250 kg de mortadela', 'Mortadela 0,25 kg'],
  ['3 pacotes de bolacha', 'Bolacha 3 pacote'],
  // unidades por extenso e abreviadas
  ['dois litros de leite', 'Leite 2 L'],
  ['duzentos mililitros de azeite', 'Azeite 200 ml'],
  ['duzentos e cinquenta gramas de presunto', 'Presunto 250 g'],
  ['cento e vinte gramas de fermento', 'Fermento 120 g'],
  ['um quilograma de farinha', 'Farinha 1 kg'],
  ['dois kilos de cebola', 'Cebola 2 kg'],
  ['três unidades de sabonete', 'Sabonete 3 un'],
  ['uma unidade de abacaxi', 'Abacaxi 1 un'],
  // sem quantidade, artigos e preposições soltos
  ['arroz', 'Arroz 1 un'],
  ['um sabão em pó', 'Sabão em pó 1 un'],
  ['de detergente', 'Detergente 1 un'],
  ['do pão', 'Pão 1 un'],
  ['a manteiga', 'Manteiga 1 un'],
  ['umas cebolas', 'Cebolas 1 un'],
  // quantidade no fim
  ['arroz dois quilos', 'Arroz 2 kg'],
  ['café 1 pacote', 'Café 1 pacote'],
  // inteiro fora de kg/g/L/ml (Parte 2)
  ['meio pacote de café', 'Café 1 pacote'],
  ['1,5 caixa de leite', 'Leite 2 caixa'],
  ['2.4 pacotes de bolacha', 'Bolacha 2 pacote'],
  // separadores
  ['arroz e feijão', 'Arroz 1 un · Feijão 1 un'],
  ['arroz mais feijão mais farinha', 'Arroz 1 un · Feijão 1 un · Farinha 1 un'],
  ['leite depois pão', 'Leite 1 un · Pão 1 un'],
  ['ovos também queijo', 'Ovos 1 un · Queijo 1 un'],
  ['ovos; queijo. presunto', 'Ovos 1 un · Queijo 1 un · Presunto 1 un'],
  ['café\nchá', 'Café 1 un · Chá 1 un'],
  // ruído de fala
  ['eu quero dois quilos de arroz', 'Arroz 2 kg'],
  ['preciso de um pacote de café por favor', 'Café 1 pacote'],
  ['hum, ah, três leites', 'Leites 3 un'],
  ['coloca dois sabonetes', 'Sabonetes 2 un'],
  ['então anota uma dúzia de ovos', 'Ovos 1 dúzia'],
  ['adiciona arroz né', 'Arroz 1 un'],
  // maiúsculas, acentos e espaços
  ['  DOIS   QUILOS  de   AÇÚCAR ', 'Açúcar 2 kg'],
  ['Três Pacotes De Café', 'Café 3 pacote'],
  ['tres pacotes de cafe', 'Cafe 3 pacote'],
  // duplicados na mesma fala
  ['arroz, arroz', 'Arroz 2 un'],
  ['um quilo de arroz e dois quilos de arroz', 'Arroz 3 kg'],
  ['Pão francês e pao frances', 'Pão francês 2 un'],
  ['um quilo de arroz e um pacote de arroz', 'Arroz 1 kg · Arroz 1 pacote'],
  // vazias e só ruído
  ['', ''],
  ['   ', ''],
  [', , e e mais', ''],
  ['hum ah né', ''],
  ['de do da', ''],
  // QA-48: milhar, "mil", "dúzia e meia", ".5" e pedaço só com quantidade
  ['1.500 gramas de carne', 'Carne 1500 g'],
  ['2.000 ml de leite', 'Leite 2000 ml'],
  ['1.250,5 gramas de queijo', 'Queijo 1250,5 g'],
  ['mil e quinhentos gramas de carne', 'Carne 1500 g'],
  ['dois mil gramas de farinha', 'Farinha 2000 g'],
  ['2 mil ml de água', 'Água 2000 ml'],
  ['mil gramas de açúcar', 'Açúcar 1000 g'],
  ['mil duzentos e cinquenta gramas de carne', 'Carne 1250 g'],
  ['dúzia e meia de ovos', 'Ovos 18 un'],
  ['.5 kg de feijão', 'Feijão 0,5 kg'],
  ['um quilo e 500 gramas de carne', 'Carne 1500 g'],
  ['um litro e duzentos ml de leite', 'Leite 1200 ml'],
  ['dois quilos e um quilo de arroz', 'Arroz 3 kg'],
  ['um quilo e dois pacotes de café', '(sem nome) 1 kg · Café 2 pacote'],
  ['arroz e um quilo', 'Arroz 1 kg'],
  // QA-54: pausa (vírgula) não junta com o seguinte; a quantidade vai para o nome anterior sem quantidade
  ['arroz, dois quilos, feijão um quilo', 'Arroz 2 kg · Feijão 1 kg'],
  ['carne, 500 gramas e frango 1 kg', 'Carne 500 g · Frango 1 kg'],
  ['leite, dois litros', 'Leite 2 L'],
  ['um quilo, 500 gramas de carne', '(sem nome) 1 kg · Carne 500 g'],
  ['dois pacotes de café, um quilo', 'Café 2 pacote · (sem nome) 1 kg'],
  ['um quilo e frango', '(sem nome) 1 kg · Frango 1 un'],
  ['arroz, hum, dois quilos', 'Arroz 2 kg'],
  // QA-55: número por extenso no nome fica por extenso
  ['um pacote de café três corações', 'Café três corações 1 pacote'],
  ['pão sete grãos', 'Pão sete grãos 1 un'],
  ['torta mil folhas', 'Torta mil folhas 1 un'],
  ['dois pacotes de pão sete grãos', 'Pão sete grãos 2 pacote'],
  // QA-56: "pronto" no nome fica
  ['feijão pronto', 'Feijão pronto 1 un'],
  ['dois molhos pronto', 'Molhos pronto 2 un'],
  // QA-52: palavras de fechamento
  ['dois quilos de arroz, pronto', 'Arroz 2 kg'],
  ['dois quilos de arroz e é isso aí, obrigada', 'Arroz 2 kg'],
  ['café, só isso', 'Café 1 un'],
  ['café, mais nada', 'Café 1 un'],
  ['café, acabou, tchau', 'Café 1 un'],
  ['por favor, dois quilos de arroz', 'Arroz 2 kg'],
  ['por favor um pacote de café', 'Café 1 pacote'],
  ['pôr açúcar', 'Açúcar 1 un'],
  ['batata por quilo', 'Batata por quilo 1 un'],
];

describe('parseSpeech (D4): bateria de frases em pt-BR', () => {
  it(`tem pelo menos 60 frases (${PHRASES.length})`, () => {
    expect(PHRASES.length).toBeGreaterThanOrEqual(60);
  });

  it.each(PHRASES)('"%s" → %s', (phrase, expected) => {
    expect(summarize(parseSpeech(phrase))).toBe(expected);
  });
});

describe('parseSpeech: regras de nome, quantidade e limites', () => {
  it('nome passa pelo cleanName (controle, \\u0000 e surrogate solto viram espaço) e cabe em 80 caracteres', () => {
    const [item] = parseSpeech(`queijo\u0000 minas \ud800 frescal ${'x'.repeat(200)}`);
    expect(item?.name.startsWith('Queijo minas frescal')).toBe(true);
    expect(Array.from(item?.name ?? '').length).toBeLessThanOrEqual(80);
    expect(item?.name).not.toMatch(/[\u0000\ud800]/); // eslint-disable-line no-control-regex
  });

  it('quantidade nunca passa do teto (9999) nem fica abaixo de 1 fora de kg/g/L/ml', () => {
    expect(parseSpeech('99999 ovos')[0]?.quantity).toBe(9999);
    expect(parseSpeech('0 ovos')[0]?.quantity).toBe(1);
    expect(parseSpeech('0,0004 kg de sal')[0]).toMatchObject({ unit: 'kg', quantity: 1 });
  });

  it('decimais em kg/g/L/ml ficam com até 3 casas', () => {
    expect(parseSpeech('1,23456 kg de carne')[0]).toMatchObject({ quantity: 1.235, unit: 'kg' });
  });

  it('HTML e marcas de direção falados ficam como texto (o nome é só texto)', () => {
    expect(parseSpeech('<b>arroz</b>')[0]?.name).toBe('<b>arroz</b>');
  });

  it('mergeDuplicates respeita a unidade e a regra de inteiros', () => {
    expect(mergeDuplicates([
      { name: 'Ovos', quantity: 1, unit: 'duzia' },
      { name: 'ovos', quantity: 2, unit: 'duzia' },
      { name: 'Ovos', quantity: 3, unit: 'un' },
    ])).toEqual([
      { name: 'Ovos', quantity: 3, unit: 'duzia' },
      { name: 'Ovos', quantity: 3, unit: 'un' },
    ]);
  });

  it('VOICE_MAX_ITEMS é um teto conferível', () => {
    expect(VOICE_MAX_ITEMS).toBe(50);
    expect(parseSpeech(Array.from({ length: 300 }, (_, i) => `item ${i}`).join(', '))).toHaveLength(300); // o corte é na tela
  });
});

describe('planVoiceOps (D4/D6): soma duplicados da lista e monta o Desfazer', () => {
  const L = '30000000-0000-4000-8000-000000000001';
  const row = { deletedAt: null, createdAt: '', updatedAt: '', sectionId: null, priceCents: null, position: 0, listId: L } as const;
  const existing: ListItem[] = [
    { ...row, id: 'a', name: 'Arroz', quantity: 1, unit: 'kg', checked: false },
    { ...row, id: 'b', name: 'Café', quantity: 1, unit: 'pacote', checked: true }, // marcado: não soma
    { ...row, id: 'c', name: 'Leite', quantity: 2, unit: 'L', checked: false },
    { ...row, id: 'd', name: 'Ovos', quantity: 9990, unit: 'un', checked: false },
    { ...row, id: 'e', name: 'Sal', quantity: 1, unit: 'kg', checked: false, deletedAt: '2026-12-01T00:00:00Z' },
    { ...row, id: 'f', name: 'Arroz', quantity: 5, unit: 'kg', checked: false, listId: 'outra' },
  ];
  let n = 0;
  const ids = () => `novo-${++n}`;

  it('mesma chave e unidade, não marcado, mesma lista → item.update somando; o resto → item.create', () => {
    n = 0;
    const plan = planVoiceOps(parseSpeech('dois quilos de arroz, um pacote de café, um litro de leite, três leites, sal, vinte ovos'), existing, L, 'S1', ids);
    expect(plan.ops).toEqual([
      { op: 'item.update', id: 'a', quantity: 3 },
      { op: 'item.create', id: 'novo-1', listId: L, sectionId: 'S1', name: 'Café', quantity: 1, unit: 'pacote' },
      { op: 'item.update', id: 'c', quantity: 3 },
      { op: 'item.create', id: 'novo-2', listId: L, sectionId: 'S1', name: 'Leites', quantity: 3, unit: 'un' },
      { op: 'item.create', id: 'novo-3', listId: L, sectionId: 'S1', name: 'Sal', quantity: 1, unit: 'un' },
      { op: 'item.create', id: 'novo-4', listId: L, sectionId: 'S1', name: 'Ovos', quantity: 20, unit: 'un' }, // passaria de 9999
    ]);
    expect(plan.undo).toEqual([
      { op: 'item.delete', id: 'novo-1' },
      { op: 'item.delete', id: 'novo-2' },
      { op: 'item.delete', id: 'novo-3' },
      { op: 'item.delete', id: 'novo-4' },
      { op: 'item.update', id: 'a', quantity: 1 },
      { op: 'item.update', id: 'c', quantity: 2 },
    ]);
    expect([plan.created, plan.summed]).toEqual([4, 2]);
  });

  it('a chave ignora acento e caixa (itemKey) e o decimal soma sem erro de ponto flutuante', () => {
    const plan = planVoiceOps([{ name: 'ARROZ', quantity: 0.1, unit: 'kg' }, { name: 'arroz', quantity: 0.2, unit: 'kg' }], existing, L, null, ids);
    expect(plan.ops).toEqual([{ op: 'item.update', id: 'a', quantity: 1.3 }]);
  });

  it('QA-49: Desfazer subtrai da quantidade atual o que a voz somou; item mudado de unidade, abaixo do mínimo ou apagado não é mexido', () => {
    n = 0;
    const plan = planVoiceOps(parseSpeech('dois quilos de arroz, um litro de leite, café'), existing, L, null, ids);
    const now = (patch: Record<string, Partial<ListItem>>) =>
      existing.map((i) => ({ ...i, ...(i.id === 'a' ? { quantity: 3 } : i.id === 'c' ? { quantity: 3 } : {}), ...(patch[i.id] ?? {}) }));
    // nada mudou: igual ao undo estático
    expect(resolveVoiceUndo(plan, now({}))).toEqual({ ops: plan.undo, changed: [] });
    // Arroz editado para 5 kg depois: volta a 3 (5 − 2)
    expect(resolveVoiceUndo(plan, now({ a: { quantity: 5 } })).ops).toContainEqual({ op: 'item.update', id: 'a', quantity: 3 });
    // unidade mudou / ficaria abaixo do mínimo / apagado: não mexe e avisa pelo nome
    expect(resolveVoiceUndo(plan, now({ a: { unit: 'g' }, c: { quantity: 1 } }))).toEqual({ ops: [{ op: 'item.delete', id: 'novo-1' }], changed: ['Arroz', 'Leite'] });
    expect(resolveVoiceUndo(plan, now({ a: { deletedAt: '2026-12-20T00:00:00Z' } })).changed).toEqual(['Arroz']);
  });

  it('nome vazio no resumo editado é ignorado', () => {
    expect(planVoiceOps([{ name: '   ', quantity: 1, unit: 'un' }], existing, L, null, ids).ops).toEqual([]);
  });
});
