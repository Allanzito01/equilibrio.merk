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

type Token = { word: string } | { amount: number; cents: number | null };

function tokenize(text: string): Token[] {
  const clean = text
    .toLowerCase()
    .replace(/r\$\s*/g, ' ')
    .replace(/[!?;:]/g, ' ');
  const out: Token[] = [];
  for (const raw of clean.split(/\s+/)) {
    const w = raw.replace(/^[,.]+|[,.]+$/g, '');
    if (!w) continue;
    // 7,99 · 7.99 · 1.200 · 1.200,50 · 12
    const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d{1,2}))?$/.exec(w);
    if (m) {
      const intPart = Number((m[1] as string).replace(/\./g, ''));
      // "1.200" é milhar; "7.99"/"7.9" é decimal (até 2 casas)
      const dec = m[2];
      out.push({ amount: intPart, cents: dec === undefined ? null : Number(dec.padEnd(2, '0')) });
      continue;
    }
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
  }
  if (!Number.isFinite(reais)) reais = 0;
  return fit(reais * 100 + cents);
}

function fit(cents: number): number | null {
  if (!Number.isFinite(cents) || cents < 0 || cents > PRICE_MAX_CENTS) return null;
  return Math.round(cents);
}
