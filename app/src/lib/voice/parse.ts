import type { ListItem, ListOp, Unit } from '../api-types';
import { DECIMAL_UNITS, formatQuantity, QUANTITY_MAX, UNIT_LABEL } from '../lists/money';
import { cleanName, ITEM_NAME_MAX } from '../lists/ops';
import { itemKey } from '../lists/prices';

/*
 * Parte 5 (D4): a frase reconhecida pelo navegador vira itens da lista. Só funções puras: nada de
 * áudio, rede ou armazenamento aqui (D7). O resultado passa pelas mesmas regras da Parte 2
 * (cleanName, unidade e casas decimais) e soma duplicados pela chave da Parte 3 (itemKey).
 */

export interface VoiceItem {
  name: string;
  quantity: number;
  unit: Unit;
}

/** Itens por fala: o resumo fica conferível e o lote cabe no envio. */
export const VOICE_MAX_ITEMS = 50;

const UNITS_WORDS: Record<string, string> = {
  um: '1', uma: '1', dois: '2', duas: '2', tres: '3', quatro: '4', cinco: '5', seis: '6', sete: '7', oito: '8', nove: '9',
};
const TEENS: Record<string, number> = {
  dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16, dezasseis: 16,
  dezessete: 17, dezassete: 17, dezoito: 18, dezenove: 19, dezanove: 19,
};
const TENS: Record<string, number> = {
  vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, cincoenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90,
};
const HUNDREDS: Record<string, number> = {
  cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300, quatrocentos: 400, quatrocentas: 400,
  quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600, setecentos: 700, setecentas: 700,
  oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900, mil: 1000,
};
const NUMBER_WORDS: Record<string, number> = {
  ...Object.fromEntries(Object.entries(UNITS_WORDS).map(([w, n]) => [w, Number(n)])),
  ...TEENS,
  ...TENS,
  ...HUNDREDS,
};

/** Ordem de grandeza da palavra (para juntar "duzentos e cinquenta e dois"). */
function place(word: string): number {
  const f = fold(word);
  if (HUNDREDS[f] !== undefined) return 100;
  if (TENS[f] !== undefined) return 10;
  if (TEENS[f] !== undefined || UNITS_WORDS[f] !== undefined) return 1;
  return 0;
}

const UNIT_WORDS: Record<string, Unit> = {
  kg: 'kg', kilo: 'kg', kilos: 'kg', quilo: 'kg', quilos: 'kg', quilograma: 'kg', quilogramas: 'kg', kilograma: 'kg', kilogramas: 'kg',
  g: 'g', grama: 'g', gramas: 'g', gr: 'g',
  l: 'L', litro: 'L', litros: 'L',
  ml: 'ml', mililitro: 'ml', mililitros: 'ml',
  pacote: 'pacote', pacotes: 'pacote', pct: 'pacote',
  caixa: 'caixa', caixas: 'caixa', cx: 'caixa',
  duzia: 'duzia', duzias: 'duzia',
  bandeja: 'bandeja', bandejas: 'bandeja',
  unidade: 'un', unidades: 'un', un: 'un',
};

/** Palavras soltas no começo do nome ("de arroz", "um pacote do café"). */
const LEADING = new Set(['de', 'do', 'da', 'dos', 'das', 'um', 'uma', 'uns', 'umas', 'o', 'a', 'os', 'as']);
/** Ruído de fala no começo de um pedaço. */
const FILLERS = [
  'eu quero', 'eu preciso de', 'eu preciso', 'quero', 'preciso de', 'preciso', 'precisa de', 'precisa', 'tem que comprar', 'comprar', 'compra',
  'adiciona', 'adicionar', 'adicione', 'coloca', 'colocar', 'coloque', 'põe', 'pôr', 'bota', 'anota', 'anotar',
  'hum', 'humm', 'hmm', 'ah', 'ahn', 'é', 'eh', 'né', 'então', 'entao', 'aí', 'ai', 'tá', 'ta', 'ok', 'e', 'mais', 'também', 'tambem', 'depois',
];
const TRAILING_FILLERS = ['por favor', 'tá', 'ta', 'né', 'ok', 'obrigado', 'obrigada'];

/** Tira acento só para comparar palavras (o nome fica como foi falado). */
function fold(word: string): string {
  return word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function toNumber(word: string): number {
  if (/^\d+(\.\d+)?$/.test(word)) return Number(word);
  return NUMBER_WORDS[fold(word)] ?? Number.NaN;
}

const isNumberWord = (w: string) => Number.isFinite(toNumber(w));
const isHalf = (w: string) => w === 'meio' || w === 'meia';
const SEPARATORS = new Set(['e', 'mais', 'depois', 'tambem']);
const PUNCT = new Set([',', ';', '.', '!', '?']);

/**
 * Palavras da fala (minúsculas, acentos mantidos). Junta o que tem "e" dentro de um número
 * ("vinte e cinco", "um e meio", "dois quilos e meio") e protege a vírgula decimal ("1,5 kg").
 */
function tokenize(text: string): string[] {
  const raw = text
    .toLocaleLowerCase('pt-BR')
    .replace(/[\n\r]+/g, ' , ') // pausa/linha nova separa itens
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' . ')
    .replace(/([,;!?])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i] as string;
    const a = raw[i + 1] ?? '';
    const b = raw[i + 2] ?? '';
    const c = raw[i + 3] ?? '';
    if (place(w) >= 10 && a === 'e' && place(b) > 0 && place(b) < place(w)) {
      // "vinte e cinco", "duzentos e cinquenta e dois", "cento e vinte"
      let total = toNumber(w);
      let last = place(w);
      let j = i;
      while (raw[j + 1] === 'e' && place(raw[j + 2] ?? '') > 0 && place(raw[j + 2] ?? '') < last) {
        total += toNumber(raw[j + 2] as string);
        last = place(raw[j + 2] as string);
        j += 2;
      }
      out.push(String(total));
      i = j;
    } else if (isNumberWord(w) && UNIT_WORDS[fold(a)] && b === 'e' && isHalf(c)) {
      out.push(String(toNumber(w) + 0.5), a); // "dois quilos e meio" → 2.5 quilos
      i += 3;
    } else if (isNumberWord(w) && a === 'e' && isHalf(b)) {
      out.push(String(toNumber(w) + 0.5)); // "um e meio"
      i += 2;
    } else {
      out.push(w);
    }
  }
  return out;
}

/** Separa a fala em pedaços, um por item (D4: vírgula, " e ", " mais ", "depois", "também", pausa). */
export function splitPhrase(text: string): string[][] {
  const chunks: string[][] = [[]];
  for (const w of tokenize(text)) {
    if (PUNCT.has(w) || SEPARATORS.has(fold(w))) chunks.push([]);
    else chunks[chunks.length - 1]?.push(w);
  }
  return chunks.filter((c) => c.length > 0);
}

function stripFillers(words: string[]): string[] {
  let w = words;
  const matchAt = (parts: string[], at: number) => parts.every((p, i) => fold(w[at + i] ?? '') === p);
  let changed = true;
  while (changed && w.length) {
    changed = false;
    for (const filler of FILLERS) {
      const parts = fold(filler).split(' ');
      if (parts.length <= w.length && matchAt(parts, 0)) {
        w = w.slice(parts.length);
        changed = true;
        break;
      }
    }
  }
  changed = true;
  while (changed && w.length) {
    changed = false;
    for (const filler of TRAILING_FILLERS) {
      const parts = fold(filler).split(' ');
      if (parts.length <= w.length && matchAt(parts, w.length - parts.length)) {
        w = w.slice(0, w.length - parts.length);
        changed = true;
        break;
      }
    }
  }
  return w;
}

/** Quantidade + unidade no começo das palavras; devolve quantas palavras usou. */
function readAmount(words: string[]): { quantity: number | null; unit: Unit | null; used: number } {
  let i = 0;
  let quantity: number | null = null;
  let unit: Unit | null = null;
  const first = words[0] ?? '';
  // "2kg", "500g", "1.5l"
  const glued = /^(\d+(?:\.\d+)?)(kg|g|gr|l|ml|un)$/.exec(fold(first));
  if (glued) return { quantity: Number(glued[1]), unit: UNIT_WORDS[glued[2] as string] ?? null, used: 1 };
  if (isHalf(fold(first))) {
    quantity = 0.5;
    i = 1;
  } else if (first !== '' && isNumberWord(first)) {
    quantity = toNumber(first);
    i = 1;
  }
  if (quantity !== null && isHalf(fold(words[i] ?? ''))) {
    quantity += 0.5;
    i += 1;
  }
  const u = UNIT_WORDS[fold(words[i] ?? '')];
  if (u) {
    unit = u;
    i += 1;
  }
  return { quantity, unit, used: i };
}

/** Quantidade final pela regra da Parte 2: decimal só em kg/g/L/ml; fora disso inteiro, mínimo 1. */
export function fitQuantity(quantity: number, unit: Unit): number {
  if (!Number.isFinite(quantity) || quantity <= 0) return 1;
  const q = DECIMAL_UNITS.has(unit) ? Math.round(quantity * 1000) / 1000 : Math.max(1, Math.round(quantity));
  return Math.min(QUANTITY_MAX, q > 0 ? q : 1);
}

/** Nome do item: sem artigos/preposições soltos no começo, 1ª letra maiúscula, limpo e no limite. */
export function fitName(words: readonly string[]): string {
  let w = [...words];
  while (w.length && LEADING.has(fold(w[0] ?? ''))) w = w.slice(1);
  const name = cleanName(w.join(' '));
  const chars = Array.from(name).slice(0, ITEM_NAME_MAX);
  const clipped = cleanName(chars.join(''));
  if (!clipped) return '';
  return clipped.charAt(0).toLocaleUpperCase('pt-BR') + clipped.slice(1);
}

/** Um pedaço da fala → item (ou null se não sobrou nome). */
export function parseChunk(chunk: readonly string[]): VoiceItem | null {
  let words = stripFillers([...chunk]);
  if (!words.length) return null;
  const amount = readAmount(words);
  const { used } = amount;
  let { quantity, unit } = amount;
  // "dúzia de ovos" (sem número) / "meia dúzia de ovos" → 6 un
  if (quantity === null && unit !== null) quantity = 1;
  if (unit === 'duzia' && quantity !== null && !Number.isInteger(quantity)) {
    quantity = quantity * 12;
    unit = 'un';
  }
  words = words.slice(used);
  // Também aceita a quantidade no fim: "arroz dois quilos", "café 1 pacote".
  if (used === 0 && words.length >= 3) {
    const tail = readAmount(words.slice(-2));
    if (tail.used === 2 && tail.quantity !== null && tail.unit !== null) {
      quantity = tail.quantity;
      unit = tail.unit;
      words = words.slice(0, -2);
    }
  }
  const name = fitName(words);
  if (!name) return null;
  const u: Unit = unit ?? 'un';
  return { name, quantity: fitQuantity(quantity ?? 1, u), unit: u };
}

/** Chave para somar o mesmo produto na mesma unidade. */
function sameKey(item: Pick<VoiceItem, 'name' | 'unit'>): string {
  return `${itemKey(item.name) ?? fold(item.name)}\u0001${item.unit}`;
}

/** Soma duplicados da mesma fala (mesma chave e unidade); mantém a ordem da 1ª vez. */
export function mergeDuplicates(items: readonly VoiceItem[]): VoiceItem[] {
  const out: VoiceItem[] = [];
  const at = new Map<string, number>();
  for (const item of items) {
    const key = sameKey(item);
    const idx = at.get(key);
    if (idx === undefined) {
      at.set(key, out.length);
      out.push({ ...item });
    } else {
      const prev = out[idx] as VoiceItem;
      out[idx] = { ...prev, quantity: fitQuantity(prev.quantity + item.quantity, prev.unit) };
    }
  }
  return out;
}

/** Frase reconhecida → itens (D4). Frase vazia ou só ruído → []. */
export function parseSpeech(text: string): VoiceItem[] {
  if (typeof text !== 'string' || !text.trim()) return [];
  const items: VoiceItem[] = [];
  for (const chunk of splitPhrase(text)) {
    const item = parseChunk(chunk);
    if (item) items.push(item);
  }
  return mergeDuplicates(items);
}

/** "Arroz 2 kg · Café 1 pacote · Leites 3 un" (D5). */
export function summarize(items: readonly VoiceItem[]): string {
  return items.map((i) => `${i.name} ${formatQuantity(i.quantity)} ${UNIT_LABEL[i.unit]}`).join(' · ');
}

export interface VoicePlan {
  ops: ListOp[];
  /** Ops que desfazem `ops` (D6): lixeira dos criados e quantidade anterior dos somados. */
  undo: ListOp[];
  created: number;
  summed: number;
}

/**
 * D4/D6: itens conferidos → ops. Item NÃO marcado da mesma lista com a mesma chave e unidade
 * soma a quantidade (item.update); o resto vira item.create na sublista escolhida.
 */
export function planVoiceOps(
  items: readonly VoiceItem[],
  existing: readonly ListItem[],
  listId: string,
  sectionId: string | null,
  newId: () => string,
): VoicePlan {
  const ops: ListOp[] = [];
  const undo: ListOp[] = [];
  const current = new Map<string, { id: string; quantity: number; original: number }>();
  for (const it of existing) {
    if (it.listId !== listId || it.deletedAt || it.checked) continue;
    const key = sameKey(it);
    if (!current.has(key)) current.set(key, { id: it.id, quantity: it.quantity, original: it.quantity });
  }
  let created = 0;
  let summed = 0;
  for (const item of mergeDuplicates(items.filter((i) => cleanName(i.name)))) {
    const name = cleanName(item.name);
    const quantity = fitQuantity(item.quantity, item.unit);
    const match = current.get(sameKey({ name, unit: item.unit }));
    const total = match ? (DECIMAL_UNITS.has(item.unit) ? Math.round((match.quantity + quantity) * 1000) / 1000 : match.quantity + quantity) : 0;
    if (match && total <= QUANTITY_MAX) {
      ops.push({ op: 'item.update', id: match.id, quantity: total });
      match.quantity = total;
      summed += 1;
      continue;
    }
    const id = newId();
    ops.push({ op: 'item.create', id, listId, sectionId, name, quantity, unit: item.unit });
    undo.push({ op: 'item.delete', id });
    created += 1;
  }
  for (const m of current.values()) {
    if (m.quantity !== m.original) undo.push({ op: 'item.update', id: m.id, quantity: m.original });
  }
  return { ops, undo, created, summed };
}
