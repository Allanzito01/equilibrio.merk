/**
 * Dicionário embutido: itens comuns no Brasil → grupo › subgrupo. Usado quando a memória da conta
 * (item_categories) não conhece o item. Os nomes ficam no singular; a busca tolera plural simples
 * e marca depois do nome (ver `candidates`). A chave é a mesma do banco (`itemKey`).
 */
import { itemKey } from '../lists/prices';

export const GROUPS = [
  'Hortifrúti',
  'Padaria',
  'Frios e Laticínios',
  'Açougue e Peixaria',
  'Mercearia',
  'Bebidas',
  'Limpeza',
  'Higiene e Beleza',
  'Congelados',
  'Bebê',
  'Pet',
  'Utilidades',
] as const;
export type Group = (typeof GROUPS)[number];

export interface Category {
  group: Group;
  subgroup: string | null;
}

type Table = { [G in Group]: Record<string, readonly string[]> };

const TABLE: Table = {
  'Hortifrúti': {
    Frutas: [
      'banana', 'maçã', 'laranja', 'limão', 'mamão', 'manga', 'abacaxi', 'melancia', 'melão', 'uva', 'pera', 'morango',
      'abacate', 'goiaba', 'maracujá', 'tangerina', 'mexerica', 'kiwi', 'ameixa', 'pêssego', 'caqui', 'coco',
    ],
    Legumes: [
      'tomate', 'batata', 'batata doce', 'cebola', 'alho', 'cenoura', 'abobrinha', 'abóbora', 'pepino', 'pimentão',
      'berinjela', 'chuchu', 'beterraba', 'mandioca', 'aipim', 'inhame', 'quiabo', 'vagem', 'milho verde', 'gengibre',
      'cogumelo', 'champignon',
    ],
    Verduras: [
      'alface', 'rúcula', 'agrião', 'couve', 'repolho', 'brócolis', 'couve flor', 'espinafre', 'acelga', 'cheiro verde',
      'salsinha', 'cebolinha', 'coentro', 'manjericão', 'hortelã',
    ],
    Ovos: ['ovo', 'ovo caipira'],
  },
  Padaria: {
    'Pães': ['pão', 'pão francês', 'pão de forma', 'pão integral', 'pão de queijo', 'pão de leite', 'bisnaguinha', 'baguete', 'torrada', 'broa'],
    'Bolos e doces': ['bolo', 'rosca', 'sonho', 'croissant'],
  },
  'Frios e Laticínios': {
    Leite: ['leite', 'leite integral', 'leite desnatado', 'leite semidesnatado', 'leite sem lactose'],
    Iogurtes: ['iogurte', 'bebida láctea', 'coalhada', 'danone'],
    Queijos: ['queijo', 'queijo mussarela', 'mussarela', 'muçarela', 'queijo prato', 'queijo minas', 'queijo coalho', 'parmesão', 'queijo ralado', 'ricota', 'requeijão', 'cream cheese', 'catupiry'],
    Frios: ['presunto', 'apresuntado', 'mortadela', 'salame', 'peito de peru', 'blanquet', 'salsicha'],
    Outros: ['manteiga', 'margarina', 'creme de leite fresco', 'nata'],
  },
  'Açougue e Peixaria': {
    Bovinos: ['carne', 'carne moída', 'picanha', 'alcatra', 'patinho', 'acém', 'contrafilé', 'maminha', 'fraldinha', 'costela', 'músculo', 'cupim', 'coxão mole', 'coxão duro', 'fígado', 'bife'],
    Aves: ['frango', 'peito de frango', 'coxa de frango', 'sobrecoxa', 'asa de frango', 'filé de frango', 'chester', 'peru'],
    'Suínos': ['carne de porco', 'lombo', 'bisteca', 'pernil', 'bacon', 'linguiça', 'calabresa', 'paio'],
    Peixes: ['peixe', 'tilápia', 'salmão', 'merluza', 'sardinha fresca', 'camarão', 'bacalhau'],
  },
  Mercearia: {
    'Grãos e massas': ['arroz', 'feijão', 'lentilha', 'grão de bico', 'ervilha seca', 'macarrão', 'espaguete', 'lasanha', 'miojo', 'macarrão instantâneo', 'farinha de trigo', 'farinha de mandioca', 'farofa', 'fubá', 'flocão', 'aveia', 'granola', 'tapioca', 'polvilho', 'amido de milho', 'maisena'],
    'Óleos e temperos': ['óleo', 'óleo de soja', 'azeite', 'vinagre', 'sal', 'açúcar', 'açúcar mascavo', 'adoçante', 'pimenta do reino', 'orégano', 'colorau', 'páprica', 'cominho', 'canela', 'caldo de galinha', 'caldo de carne', 'tempero', 'sazon', 'shoyu', 'ketchup', 'mostarda', 'maionese', 'molho de tomate', 'extrato de tomate', 'molho inglês'],
    'Matinais': ['café', 'café solúvel', 'achocolatado', 'nescau', 'chá', 'cereal', 'sucrilhos', 'leite em pó', 'leite condensado', 'creme de leite', 'doce de leite', 'mel', 'geleia'],
    'Enlatados e conservas': ['milho', 'ervilha', 'atum', 'sardinha', 'seleta de legumes', 'azeitona', 'palmito', 'pepino em conserva'],
    'Biscoitos e doces': ['biscoito', 'bolacha', 'biscoito recheado', 'cream cracker', 'chocolate', 'bombom', 'bala', 'chiclete', 'gelatina', 'pudim', 'fermento', 'chocolate em pó', 'pipoca', 'amendoim', 'batata palha', 'salgadinho'],
  },
  Bebidas: {
    'Sem álcool': ['água', 'água mineral', 'água com gás', 'refrigerante', 'coca cola', 'guaraná', 'suco', 'suco de caixinha', 'suco em pó', 'refresco', 'água de coco', 'chá gelado', 'energético', 'isotônico'],
    'Com álcool': ['cerveja', 'vinho', 'cachaça', 'vodka', 'whisky', 'espumante'],
  },
  Limpeza: {
    Roupas: ['sabão em pó', 'sabão líquido', 'lava roupas', 'amaciante', 'alvejante', 'tira manchas', 'sabão em barra', 'vanish'],
    Cozinha: ['detergente', 'esponja', 'palha de aço', 'bombril', 'lava louças', 'pano de prato', 'limpa forno'],
    Casa: ['água sanitária', 'desinfetante', 'multiuso', 'limpador', 'limpa vidro', 'cera', 'lustra móveis', 'álcool', 'álcool em gel', 'pano de chão', 'flanela', 'vassoura', 'rodo', 'pá de lixo', 'balde', 'saco de lixo', 'luva', 'inseticida', 'repelente', 'aromatizante', 'desentupidor', 'sabão', 'pedra sanitária'],
  },
  'Higiene e Beleza': {
    Banho: ['sabonete', 'sabonete líquido', 'shampoo', 'xampu', 'condicionador', 'creme de cabelo', 'creme para pentear', 'desodorante', 'esponja de banho'],
    Bucal: ['creme dental', 'pasta de dente', 'escova de dente', 'fio dental', 'enxaguante bucal'],
    Cuidados: ['papel higiênico', 'absorvente', 'protetor solar', 'hidratante', 'cotonete', 'algodão', 'aparelho de barbear', 'lâmina de barbear', 'espuma de barbear', 'lenço umedecido', 'curativo', 'esmalte', 'acetona', 'protetor diário'],
  },
  Congelados: {
    Pratos: ['pizza', 'lasanha congelada', 'hambúrguer', 'nuggets', 'empanado', 'batata frita congelada', 'pão de queijo congelado', 'polpa de fruta', 'vegetais congelados'],
    Sobremesas: ['sorvete', 'picolé', 'açaí'],
    Gelo: ['gelo'],
  },
  'Bebê': {
    Fraldas: ['fralda', 'fralda descartável', 'pomada para assadura'],
    'Alimentação': ['fórmula infantil', 'leite infantil', 'papinha', 'mingau'],
    Cuidados: ['lenço umedecido infantil', 'shampoo infantil', 'sabonete infantil'],
  },
  Pet: {
    'Ração': ['ração', 'ração para cachorro', 'ração para gato', 'sachê', 'petisco', 'osso para cachorro'],
    Cuidados: ['areia de gato', 'areia sanitária', 'tapete higiênico', 'antipulgas'],
  },
  Utilidades: {
    Cozinha: ['papel toalha', 'papel alumínio', 'filme plástico', 'papel manteiga', 'guardanapo', 'copo descartável', 'prato descartável', 'talher descartável', 'saco plástico', 'saco de freezer', 'filtro de café', 'fósforo', 'palito de dente'],
    Casa: ['pilha', 'lâmpada', 'vela', 'carvão', 'fita adesiva', 'isqueiro', 'extensão', 'carregador'],
  },
};

/** chave → categoria. Montado uma vez, com a mesma chave do banco. */
export const DICTIONARY: ReadonlyMap<string, Category> = (() => {
  const map = new Map<string, Category>();
  for (const group of GROUPS) {
    for (const [subgroup, names] of Object.entries(TABLE[group])) {
      for (const name of names) {
        const key = itemKey(name);
        if (key && !map.has(key)) map.set(key, { group, subgroup });
      }
    }
  }
  return map;
})();

/** Plural simples → singular, palavra por palavra (limões → limão, pães → pão, tomates → tomate). */
export function singular(key: string): string {
  return key
    .split(' ')
    .map((w) => {
      if (w.length < 4) return w;
      if (w.endsWith('oes') || w.endsWith('aes')) return `${w.slice(0, -3)}ao`;
      if (w.endsWith('ais')) return `${w.slice(0, -3)}al`;
      if (w.endsWith('ns')) return `${w.slice(0, -2)}m`;
      if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
      return w;
    })
    .join(' ');
}

/**
 * Níveis de busca, do mais específico para o mais curto: o nome inteiro (e o singular), depois
 * tirando palavras do fim (marca/tamanho depois do nome: "sabao em po omo 1 kg" → "sabao em po").
 */
export function levels(key: string): string[][] {
  const words = key.split(' ');
  const out: string[][] = [];
  for (let n = words.length; n >= 1; n--) {
    const prefix = words.slice(0, n).join(' ');
    const one = singular(prefix);
    out.push(one === prefix ? [prefix] : [prefix, one]);
  }
  return out;
}

/** As mesmas formas, em sequência. */
export function candidates(key: string): string[] {
  return levels(key).flat();
}

/** Categoria do dicionário para um nome de item (null = não conhece). */
export function dictionaryCategory(name: string): Category | null {
  const key = itemKey(name);
  if (!key) return null;
  for (const c of candidates(key)) {
    const hit = DICTIONARY.get(c);
    if (hit) return hit;
  }
  return null;
}
