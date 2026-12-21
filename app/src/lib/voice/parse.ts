import type { ListItem, ListOp, Unit } from '../api-types';
import { DECIMAL_UNITS, formatQuantity, QUANTITY_MAX, quantityProblem, UNIT_LABEL } from '../lists/money';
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
  oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900,
};
const NUMBER_WORDS: Record<string, number> = {
  ...Object.fromEntries(Object.entries(UNITS_WORDS).map(([w, n]) => [w, Number(n)])),
  ...TEENS,
  ...TENS,
  ...HUNDREDS,
  mil: 1000,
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
  'por favor', 'eu quero', 'eu preciso de', 'eu preciso', 'quero', 'preciso de', 'preciso', 'precisa de', 'precisa', 'tem que comprar', 'comprar', 'compra',
  'adiciona', 'adicionar', 'adicione', 'coloca', 'colocar', 'coloque', 'põe', 'pôr', 'bota', 'anota', 'anotar',
  'hum', 'humm', 'hmm', 'ah', 'ahn', 'é', 'eh', 'né', 'então', 'entao', 'aí', 'ai', 'tá', 'ta', 'ok', 'e', 'mais', 'também', 'tambem', 'depois',
];
const TRAILING_FILLERS = ['por favor', 'tá', 'ta', 'né', 'ok', 'obrigado', 'obrigada', 'valeu'];
/** QA-56: fechamento que também é parte de nome de produto ("feijão pronto"): só vale como pedaço inteiro. */
const WHOLE_ONLY = new Set(['pronto', 'nada']);
/** QA-52: o que se diz no fim de uma lista. Pedaço que é só isso vira ruído. */
const CLOSINGS = ['é isso aí', 'é isso ai', 'é isso', 'só isso', 'mais nada', 'nada mais', 'nada', 'pronto', 'acabou', 'terminei', 'tchau', 'obrigado', 'obrigada', 'valeu', 'por favor'];

/** Tira acento só para comparar palavras (o nome fica como foi falado). */
function fold(word: string): string {
  return word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/**
 * Chave para comparar com as listas de ruído: sem acento, exceto onde o acento muda a palavra
 * ("pôr" ≠ "por", "é" ≠ "e" — QA-52).
 */
function noiseKey(word: string): string {
  const lower = word.toLocaleLowerCase('pt-BR');
  return lower === 'pôr' || lower === 'é' ? lower : fold(word);
}

/**
 * QA-55: número falado por extenso vira token "valor\ue001palavras" (espaços como \ue002), para o
 * nome voltar por extenso ("Café três corações") e o número valer só na posição de quantidade.
 */
const SPOKEN_MARK = '\ue001';
const SPOKEN_SPACE = '\ue002';
const spokenToken = (value: number, words: readonly string[]) => `${value}${SPOKEN_MARK}${words.join(SPOKEN_SPACE)}`;
/** Token → como foi falado (para o nome). */
function spokenForm(token: string): string {
  const at = token.indexOf(SPOKEN_MARK);
  return at < 0 ? token : token.slice(at + 1).split(SPOKEN_SPACE).join(' ');
}

function toNumber(token: string): number {
  const word = token.split(SPOKEN_MARK)[0] as string;
  if (/^\d+(\.\d+)?$/.test(word)) return Number(word);
  if (/^\.\d+$/.test(word)) return Number(`0${word}`); // QA-48: .5 = 0,5
  return NUMBER_WORDS[fold(word)] ?? Number.NaN;
}

const isNumberWord = (w: string) => Number.isFinite(toNumber(w));
const isHalf = (w: string) => w === 'meio' || w === 'meia';
const SEPARATORS = new Set(['e', 'mais', 'depois', 'tambem']);
const PUNCT = new Set([',', ';', '.', '!', '?']);

/**
 * Número escrito pelo reconhecedor → forma canônica (ponto decimal). QA-48: "1.500" e "2.000" são
 * milhar (pt-BR); "1,5" (vírgula, marcada antes com \ue000) é decimal; ".5" é 0,5.
 */
function canonicalNumber(token: string): string {
  return token.replace(/^[\d.\ue000]*\d[\d.\ue000]*/, (m) => {
    if (m.includes('\ue000')) return m.replace(/\./g, '').replace('\ue000', '.');
    if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(m)) return m.replace(/\./g, '');
    if (m.startsWith('.')) return `0${m}`;
    return m;
  });
}

const isNumeric = (w: string) => /^\d+(\.\d+)?$/.test(w);
const isUnitWord = (w: string) => UNIT_WORDS[fold(w)] !== undefined;

/**
 * Lê um número falado a partir de `i`: "vinte e cinco", "duzentos e cinquenta e dois",
 * "mil e quinhentos", "dois mil", "2 mil" (QA-48: "mil" multiplica). null = não há número.
 */
function readNumberPhrase(raw: readonly string[], i: number): { value: number; next: number } | null {
  let total = 0;
  let current = 0;
  let last = Number.POSITIVE_INFINITY; // ordem de grandeza da última palavra (100/10/1)
  let j = i;
  let any = false;
  for (;;) {
    const w = raw[j] ?? '';
    if (fold(w) === 'mil') {
      total += (current || 1) * 1000;
      current = 0;
      last = Number.POSITIVE_INFINITY;
      j += 1;
      any = true;
    } else if (!any && isNumeric(w) && fold(raw[j + 1] ?? '') === 'mil') {
      current = Number(w); // "2 mil"
      j += 1;
      any = true;
      continue;
    } else if (place(w) > 0 && place(w) < last) {
      current += toNumber(w);
      last = place(w);
      j += 1;
      any = true;
    } else {
      break;
    }
    const here = raw[j] ?? '';
    if (fold(here) === 'mil' && total === 0) continue; // "dois mil"
    if (last === Number.POSITIVE_INFINITY && place(here) >= 100) continue; // "mil duzentos"
    // senão, continua só com "e" + número de ordem menor ("vinte e cinco", "mil e quinhentos")
    const after = raw[j + 1] ?? '';
    if (here === 'e' && place(after) > 0 && place(after) < last) {
      j += 1;
      continue;
    }
    break;
  }
  return any ? { value: total + current, next: j } : null;
}

/**
 * Palavras da fala (minúsculas, acentos mantidos), com os números já juntados ("vinte e cinco",
 * "mil e quinhentos", "um e meio", "dois quilos e meio", "dúzia e meia") e a vírgula decimal
 * protegida ("1,5 kg").
 */
function tokenize(text: string): string[] {
  const raw = text
    .toLocaleLowerCase('pt-BR')
    .replace(/[\n\r]+/g, ' , ') // pausa/linha nova separa itens
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/(\d),(\d)/g, '$1\ue000$2') // vírgula decimal
    .replace(/\.(?!\d)/g, ' . ') // ponto que não é de número separa
    .replace(/([,;!?])/g, ' $1 ')
    .split(/\s+/)
    .filter(Boolean)
    .map(canonicalNumber);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i] as string;
    let value: number | null = null;
    let j = i;
    if (isNumeric(w)) {
      const big = fold(raw[i + 1] ?? '') === 'mil' ? readNumberPhrase(raw, i) : null;
      value = big ? big.value : Number(w);
      j = big ? big.next : i + 1;
    } else {
      const spoken = readNumberPhrase(raw, i);
      if (spoken) {
        value = spoken.value;
        j = spoken.next;
      }
    }
    if (value !== null) {
      const a = raw[j] ?? '';
      const b = raw[j + 1] ?? '';
      const c = raw[j + 2] ?? '';
      if (isUnitWord(a) && b === 'e' && isHalf(c)) {
        out.push(String(value + 0.5), a); // "dois quilos e meio"
        i = j + 2;
      } else if (a === 'e' && isHalf(b)) {
        out.push(String(value + 0.5)); // "um e meio"
        i = j + 1;
      } else {
        out.push(isNumeric(w) && j === i + 1 ? w : spokenToken(value, raw.slice(i, j)));
        i = j - 1;
      }
      continue;
    }
    if (isUnitWord(w) && raw[i + 1] === 'e' && isHalf(raw[i + 2] ?? '')) {
      out.push('1.5', w); // QA-48: "dúzia e meia" (sem número)
      i += 2;
      continue;
    }
    out.push(w);
  }
  return out;
}

/** Separa a fala em pedaços, um por item (D4: vírgula, " e ", " mais ", "depois", "também", pausa). */
export function splitPhrase(text: string): string[][] {
  return splitWithLinks(text).map((c) => c.words);
}

/**
 * Pedaços e como cada um se liga ao anterior: 'e' (" e ", "mais", "depois", "também" na mesma fala)
 * ou 'pausa' (vírgula, ponto ou a vírgula que o useVoice põe entre resultados) — QA-54.
 */
function splitWithLinks(text: string): { words: string[]; link: 'e' | 'pausa' }[] {
  const chunks: { words: string[]; link: 'e' | 'pausa' }[] = [{ words: [], link: 'pausa' }];
  let pending: 'e' | 'pausa' | null = null;
  for (const w of tokenize(text)) {
    const isPunct = PUNCT.has(w);
    if (isPunct || SEPARATORS.has(noiseKey(w))) {
      // pausa vence: "arroz, e dois quilos" ainda é uma pausa
      pending = isPunct || pending === 'pausa' ? 'pausa' : 'e';
      continue;
    }
    if (pending) {
      chunks.push({ words: [], link: pending });
      pending = null;
    }
    chunks[chunks.length - 1]?.words.push(w);
  }
  return chunks.filter((c) => c.words.length > 0);
}

function stripFillers(words: string[]): string[] {
  let w = words;
  const matchAt = (parts: string[], at: number) => parts.every((p, i) => noiseKey(w[at + i] ?? '') === p);
  let changed = true;
  while (changed && w.length) {
    changed = false;
    for (const filler of FILLERS) {
      const parts = filler.split(' ').map(noiseKey);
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
    for (const filler of [...TRAILING_FILLERS, ...CLOSINGS.filter((c) => !WHOLE_ONLY.has(c))]) {
      const parts = filler.split(' ').map(noiseKey);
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
  let w = words.flatMap((t) => spokenForm(t).split(' '));
  while (w.length && LEADING.has(fold(w[0] ?? ''))) w = w.slice(1);
  const name = cleanName(w.join(' '));
  const chars = Array.from(name).slice(0, ITEM_NAME_MAX);
  const clipped = cleanName(chars.join(''));
  if (!clipped) return '';
  return clipped.charAt(0).toLocaleUpperCase('pt-BR') + clipped.slice(1);
}

/** QA-52: pedaço que é só fechamento ("pronto", "é isso aí", "mais nada", "obrigado") é ruído. */
function onlyClosing(words: readonly string[]): boolean {
  const said = words.map(noiseKey).join(' ');
  if (!said) return true;
  const phrases = [...CLOSINGS, ...TRAILING_FILLERS].map((c) => c.split(' ').map(noiseKey).join(' '));
  // consome frases de fechamento do começo até acabar
  let rest = said;
  for (let guard = 0; guard < 20 && rest; guard++) {
    const hit = phrases.find((p) => rest === p || rest.startsWith(`${p} `));
    if (!hit) return false;
    rest = rest.slice(hit.length).trim();
  }
  return rest === '';
}

/**
 * Um pedaço da fala → item. null = ruído. Pedaço só com quantidade/unidade e sem nome volta com
 * `name: ''` (QA-48: nunca descartar calado; a tela pede o nome).
 */
export function parseChunk(chunk: readonly string[]): VoiceItem | null {
  return chunkInfo(chunk)?.item ?? null;
}

interface ChunkInfo {
  item: VoiceItem;
  /** Quantidade ou unidade dita (senão, 1 un padrão). */
  spoken: boolean;
  /** A quantidade veio no começo ("500 gramas de carne"). */
  leading: boolean;
}

function chunkInfo(chunk: readonly string[]): ChunkInfo | null {
  if (onlyClosing(chunk)) return null;
  let words = stripFillers([...chunk]);
  if (!words.length || onlyClosing(words)) return null;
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
  if (!name && quantity === null && unit === null) return null;
  const u: Unit = unit ?? 'un';
  return { item: { name, quantity: fitQuantity(quantity ?? 1, u), unit: u }, spoken: quantity !== null || unit !== null, leading: used > 0 };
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
    if (!item.name) {
      out.push({ ...item }); // sem nome: cada um fica na sua linha (a tela pede o nome)
      continue;
    }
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
  const parts: (ChunkInfo & { link: 'e' | 'pausa' })[] = [];
  let brokenLink = false;
  for (const chunk of splitWithLinks(text)) {
    const info = chunkInfo(chunk.words);
    if (!info) {
      brokenLink = true; // ruído no meio separa como pausa
      continue;
    }
    parts.push({ ...info, link: brokenLink ? 'pausa' : chunk.link });
    brokenLink = false;
  }
  return mergeDuplicates(joinAmountOnly(parts));
}

/** kg↔g e L↔ml: a menor e o fator. */
const SMALLER: Partial<Record<Unit, { unit: Unit; factor: number }>> = { kg: { unit: 'g', factor: 1000 }, L: { unit: 'ml', factor: 1000 } };

/** Soma duas quantidades se as unidades combinam (mesma, kg↔g, L↔ml), na unidade menor. */
function addCompatible(a: VoiceItem, b: VoiceItem): { quantity: number; unit: Unit } | null {
  if (a.unit === b.unit) return { quantity: a.quantity + b.quantity, unit: a.unit };
  const toSmall = (i: VoiceItem) => {
    const s = SMALLER[i.unit];
    return s ? { unit: s.unit, quantity: i.quantity * s.factor } : { unit: i.unit, quantity: i.quantity };
  };
  const x = toSmall(a);
  const y = toSmall(b);
  return x.unit === y.unit ? { quantity: Math.round((x.quantity + y.quantity) * 1000) / 1000, unit: x.unit } : null;
}

/**
 * Pedaço só com quantidade (sem nome) — QA-48/QA-54:
 * 1. o pedaço ANTERIOR tem nome e quantidade padrão (nada dito): a quantidade é dele
 *    ("arroz" [pausa] "dois quilos" → Arroz 2 kg);
 * 2. senão, ligado por "e" ao SEGUINTE, que começa com quantidade de unidade que combina: soma na
 *    unidade menor ("um quilo e 500 gramas de carne" → Carne 1500 g). Pausa não junta;
 * 3. senão, fica como linha sem nome (a tela pede o nome).
 */
function joinAmountOnly(parts: readonly (ChunkInfo & { link: 'e' | 'pausa' })[]): VoiceItem[] {
  const out: VoiceItem[] = [];
  let prevDefault = false; // o último de `out` tem nome e quantidade padrão e pode receber
  for (let k = 0; k < parts.length; k++) {
    const part = parts[k] as ChunkInfo & { link: 'e' | 'pausa' };
    if (part.item.name) {
      out.push(part.item);
      prevDefault = !part.spoken;
      continue;
    }
    const prev = out[out.length - 1];
    if (prevDefault && prev) {
      out[out.length - 1] = { name: prev.name, quantity: part.item.quantity, unit: part.item.unit };
      prevDefault = false;
      continue;
    }
    const next = parts[k + 1];
    const sum = next && next.link === 'e' && next.item.name && next.leading ? addCompatible(part.item, next.item) : null;
    if (next && sum) {
      out.push({ name: next.item.name, unit: sum.unit, quantity: fitQuantity(sum.quantity, sum.unit) });
      prevDefault = false;
      k += 1;
      continue;
    }
    out.push(part.item);
    prevDefault = false;
  }
  return out;
}

/** "Arroz 2 kg · Café 1 pacote · Leites 3 un" (D5). */
export function summarize(items: readonly VoiceItem[]): string {
  return items.map((i) => `${i.name || '(sem nome)'} ${formatQuantity(i.quantity)} ${UNIT_LABEL[i.unit]}`).join(' · ');
}

/** O que a voz somou num item que já estava na lista (QA-49: o Desfazer subtrai só isso). */
export interface VoiceAddition {
  id: string;
  name: string;
  unit: Unit;
  amount: number;
}

export interface VoicePlan {
  ops: ListOp[];
  /**
   * Ops que desfazem `ops` se nada mudar depois (D6): lixeira dos criados e quantidade anterior dos
   * somados. A tela usa `resolveVoiceUndo`, que olha a quantidade atual.
   */
  undo: ListOp[];
  /** Itens criados pela voz (vão para a lixeira no Desfazer). */
  createdIds: string[];
  /** Somas feitas em itens existentes. */
  added: VoiceAddition[];
  created: number;
  summed: number;
}

const roundQty = (q: number, unit: Unit) => (DECIMAL_UNITS.has(unit) ? Math.round(q * 1000) / 1000 : q);

/**
 * QA-49: Desfazer = lixeira dos criados + subtrair da quantidade ATUAL o que a voz somou. Se o item
 * sumiu, mudou de unidade ou ficaria abaixo do mínimo, não mexe nele e devolve o nome para avisar.
 */
export function resolveVoiceUndo(
  plan: Pick<VoicePlan, 'createdIds' | 'added'>,
  current: readonly ListItem[],
): { ops: ListOp[]; changed: string[] } {
  const ops: ListOp[] = plan.createdIds.map((id) => ({ op: 'item.delete', id }));
  const changed: string[] = [];
  const total = new Map<string, VoiceAddition>();
  for (const a of plan.added) {
    const prev = total.get(a.id);
    total.set(a.id, prev ? { ...prev, amount: roundQty(prev.amount + a.amount, a.unit) } : { ...a });
  }
  for (const a of total.values()) {
    const item = current.find((i) => i.id === a.id);
    const next = item ? roundQty(item.quantity - a.amount, a.unit) : NaN;
    if (!item || item.deletedAt || item.unit !== a.unit || quantityProblem(next, a.unit) !== null) {
      changed.push(item?.name ?? a.name);
      continue;
    }
    ops.push({ op: 'item.update', id: a.id, quantity: next });
  }
  return { ops, changed };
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
  const current = new Map<string, { id: string; name: string; quantity: number; original: number }>();
  const createdIds: string[] = [];
  const added: VoiceAddition[] = [];
  for (const it of existing) {
    if (it.listId !== listId || it.deletedAt || it.checked) continue;
    const key = sameKey(it);
    if (!current.has(key)) current.set(key, { id: it.id, name: it.name, quantity: it.quantity, original: it.quantity });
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
      added.push({ id: match.id, name: match.name, unit: item.unit, amount: quantity });
      summed += 1;
      continue;
    }
    const id = newId();
    ops.push({ op: 'item.create', id, listId, sectionId, name, quantity, unit: item.unit });
    undo.push({ op: 'item.delete', id });
    createdIds.push(id);
    created += 1;
  }
  for (const m of current.values()) {
    if (m.quantity !== m.original) undo.push({ op: 'item.update', id: m.id, quantity: m.original });
  }
  return { ops, undo, createdIds, added, created, summed };
}
