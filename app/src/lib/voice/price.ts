/**
 * Preço falado em pt-BR → centavos (função pura). Só preenche o campo; quem fala confere e salva.
 * Exemplos: "doze e noventa" → 1290; "doze reais e noventa centavos" → 1290; "um real e cinquenta" → 150;
 * "R$ 7,99" → 799; "dezenove" → 1900; "noventa e nove centavos" → 99; "mil e duzentos" → 120000.
 * Regra do "e": continua o número quando a ordem cai ("vinte e cinco", "cento e doze", "mil e
 * duzentos"); senão começa os centavos ("doze e noventa", "dois e cinquenta").
 */
import { PRICE_MAX_CENTS } from '../lists/money';

const fold = (w: string) => w.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// valor e "ordem" (1: unidades e 10–19, 10: dezenas, 100: centenas). 10–19 contam como unidade:
// "doze e noventa" não é um número só.
const WORDS: Record<string, [number, number]> = {
  zero: [0, 1], um: [1, 1], uma: [1, 1], dois: [2, 1], duas: [2, 1], tres: [3, 1], quatro: [4, 1], cinco: [5, 1],
  seis: [6, 1], sete: [7, 1], oito: [8, 1], nove: [9, 1], dez: [10, 1], onze: [11, 1], doze: [12, 1], treze: [13, 1],
  catorze: [14, 1], quatorze: [14, 1], quinze: [15, 1], dezesseis: [16, 1], dezessete: [17, 1], dezoito: [18, 1],
  dezenove: [19, 1], vinte: [20, 10], trinta: [30, 10], quarenta: [40, 10], cinquenta: [50, 10], sessenta: [60, 10],
  setenta: [70, 10], oitenta: [80, 10], noventa: [90, 10], cem: [100, 100], cento: [100, 100], duzentos: [200, 100],
  duzentas: [200, 100], trezentos: [300, 100], trezentas: [300, 100], quatrocentos: [400, 100], quatrocentas: [400, 100],
  quinhentos: [500, 100], quinhentas: [500, 100], seiscentos: [600, 100], seiscentas: [600, 100], setecentos: [700, 100],
  setecentas: [700, 100], oitocentos: [800, 100], oitocentas: [800, 100], novecentos: [900, 100], novecentas: [900, 100],
};
const REAL = new Set(['real', 'reais']);
const CENT = new Set(['centavo', 'centavos']);
const AND = new Set(['e', 'com']);

/** `digits`: o número veio só em algarismos, sem separador (ex.: "50"), e com quantos dígitos. */
type Token = { word: string } | { amount: number; cents: number | null; digits?: number };

/**
 * Número em algarismos como o reconhecedor devolve: "15", "15.50", "15,5", "1.250", "1.250,90",
 * "1,250.90", "15:50" (o Chrome às vezes escreve "quinze e cinquenta" como hora).
 * Regra: separador (. ou ,) com 1 ou 2 dígitos depois é decimal; com 3 é milhar; os anteriores
 * ao decimal precisam ser grupos de 3. "15:50" = 15 reais e 50 centavos. null = não é preço.
 */
export function readDigits(w: string): { amount: number; cents: number | null; digits?: number } | null {
  const time = /^(\d{1,4}):(\d{2})$/.exec(w);
  if (time) return { amount: Number(time[1]), cents: Number(time[2]) };
  if (!/^\d+(?:[.,]\d+)*$/.test(w)) return null;
  const parts = w.split(/[.,]/);
  if (parts.length === 1) return { amount: Number(w), cents: null, digits: w.length };
  const last = parts[parts.length - 1] as string;
  const decimal = last.length <= 2;
  const intParts = decimal ? parts.slice(0, -1) : parts;
  // milhar: o 1º grupo tem 1–3 dígitos e os outros exatamente 3
  const groupsOk = intParts.every((g, k) => (k === 0 ? g.length >= 1 && (intParts.length === 1 || g.length <= 3) : g.length === 3));
  if (!groupsOk || (!decimal && last.length !== 3)) return null;
  return { amount: Number(intParts.join('')), cents: decimal ? Number(last.padEnd(2, '0')) : null };
}

function tokenize(text: string): Token[] {
  const clean = text
    .toLowerCase()
    .replace(/r\$\s*/g, ' ')
    .replace(/[!?;]/g, ' ')
    .replace(/:(?!\d)|(?<!\d):/g, ' '); // ":" só fica entre algarismos ("15:50")
  const out: Token[] = [];
  for (const raw of clean.split(/\s+/)) {
    const w = raw.replace(/^[,.]+|[,.]+$/g, '');
    if (!w) continue;
    const n = readDigits(w);
    if (n) {
      out.push(n);
      continue;
    }
    if (/^\d/.test(w)) continue; // algarismos que não formam preço ("1,2,3"): ignora
    out.push({ word: fold(w) });
  }
  return out;
}

/** Lê um número (palavras ou algarismos) a partir de i. */
function readNumber(t: Token[], i: number): { value: number; cents: number | null; next: number } | null {
  const first = t[i];
  if (!first) return null;
  if ('amount' in first) return { value: first.amount, cents: first.cents, next: i + 1 };
  let total = 0;
  let current = 0;
  let last = Number.POSITIVE_INFINITY;
  let j = i;
  let any = false;
  for (;;) {
    const tok = t[j];
    const word = tok && 'word' in tok ? tok.word : '';
    if (word === 'mil') {
      total += (current || 1) * 1000;
      current = 0;
      last = Number.POSITIVE_INFINITY;
      j += 1;
      any = true;
    } else if (WORDS[word] && (WORDS[word] as [number, number])[1] < last) {
      const [v, o] = WORDS[word] as [number, number];
      current += v;
      last = o;
      j += 1;
      any = true;
    } else {
      break;
    }
    // "e" + número de ordem menor continua o mesmo número
    const andTok = t[j];
    const after = t[j + 1];
    const afterWord = after && 'word' in after ? after.word : '';
    if (andTok && 'word' in andTok && andTok.word === 'e' && (afterWord === 'mil' ? false : WORDS[afterWord] && (WORDS[afterWord] as [number, number])[1] < last)) {
      j += 1;
    }
  }
  return any ? { value: total + current, cents: null, next: j } : null;
}

const isWord = (t: Token | undefined, set: Set<string>) => !!t && 'word' in t && set.has(t.word);

/** Centavos, ou null se não deu para entender um valor. */
export function parsePriceBRL(text: string): number | null {
  if (typeof text !== 'string') return null;
  const t = tokenize(text);
  // pula o que vem antes do primeiro número ("custa", "o preço é", "tá")
  let i = t.findIndex((_, k) => readNumber(t, k) !== null);
  if (i < 0) return null;
  const first = readNumber(t, i) as NonNullable<ReturnType<typeof readNumber>>;
  i = first.next;
  if (first.cents !== null) return fit(first.value * 100 + first.cents); // "7,99"
  if (isWord(t[i], CENT)) return first.value < 100 ? fit(first.value) : null; // "noventa e nove centavos"
  let reais = first.value;
  if (isWord(t[i], REAL)) i += 1;
  let cents = 0;
  if (isWord(t[i], AND)) {
    const second = readNumber(t, i + 1);
    if (second && second.cents === null && second.value < 100) cents = second.value;
    else if (second) return null; // "doze e 150": não é preço
  } else if (isWord(t[i - 1], REAL)) {
    // "doze reais noventa"
    const second = readNumber(t, i);
    if (second && second.cents === null && second.value < 100) cents = second.value;
  } else {
    // "15 50": o reconhecedor separa os centavos com espaço (dois algarismos depois do valor)
    const tok = t[i];
    const prev = t[i - 1];
    if (tok && 'amount' in tok && tok.digits === 2 && prev && 'amount' in prev && prev.cents === null) cents = tok.amount;
  }
  if (!Number.isFinite(reais)) reais = 0;
  return fit(reais * 100 + cents);
}

function fit(cents: number): number | null {
  if (!Number.isFinite(cents) || cents < 0 || cents > PRICE_MAX_CENTS) return null;
  return Math.round(cents);
}

/**
 * O que o reconhecedor entregou numa escuta → um texto só. O Chrome Android costuma repetir a
 * frase inteira a cada nova final ("15", depois "15,50"): a que está contida no começo de uma
 * posterior sai. Sem nenhuma final (o Safari às vezes para assim), vale o último provisório.
 */
export function spokenPrice(finals: readonly string[], interim = ''): string {
  const norm = (x: string) => x.trim().toLowerCase();
  const kept = finals.filter((f, k) => norm(f) && !finals.slice(k + 1).some((later) => norm(later).startsWith(norm(f))));
  const text = kept.join(' ').trim();
  return text || interim.trim();
}
