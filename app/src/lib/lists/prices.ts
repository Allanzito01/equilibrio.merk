import type { ItemSuggestion, ListItem, Market, PaidPrice, PricePoint, PriceSummaryRow, Unit } from '../api-types';
import { lineCents, quantityProblem } from './money';

/*
 * Parte 3 — mercados, último preço, estimativa e comparação (docs/plano-parte-3.md, D3–D9).
 * Funções puras. As RPCs de leitura (price_summary, item_suggestions) são calculadas aqui para o
 * modo simulado e os testes, com as MESMAS regras do banco (migration 0015, docs/api.md).
 */

/* ---------- chave do produto (D9) ---------- */

/** Marcas combinantes (acento em NFD) e caracteres invisíveis (inclusive direção/formatação, 0016): removidos. */
const REMOVE = /[\u0300-\u036f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** A–Z e a tabela de acentos do português (maiúsculas e minúsculas). */
const FROM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ';
const TO = 'abcdefghijklmnopqrstuvwxyzaaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn';
/** Controles e espaços Unicode (lista fixa): viram UM espaço. */
// eslint-disable-next-line no-control-regex
const SPACES = /[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
/** Tirados das pontas: espaço e pontuação (lista fixa). */
const TRIM = ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~«»“”‘’„‚‹›‐‑‒–—…¡¿·•';
const KEY_MAX = 80;

/**
 * Chave do produto: espelha EXATAMENTE `app_private.item_key` do banco (vetores comuns em
 * supabase/tests/fixtures/item-key-vectors.json). Não usa toLowerCase()/normalize()/\s, que
 * dependem do locale e da versão do Unicode. null = sem chave (não gera preço nem sugestão).
 * O \u0000 nunca chega ao banco (cleanName troca por espaço); aqui ele também vira espaço.
 */
export function itemKey(name: string): string | null {
  // eslint-disable-next-line no-control-regex
  let s = name.replace(/\u0000/g, ' ').replace(REMOVE, '');
  s = Array.from(s, (ch) => {
    const i = FROM.indexOf(ch);
    return i >= 0 ? (TO[i] ?? ch) : ch;
  }).join('');
  s = s.replace(SPACES, ' ');
  const chars = Array.from(s);
  let a = 0;
  let b = chars.length;
  while (a < b && TRIM.includes(chars[a] ?? '')) a++;
  while (b > a && TRIM.includes(chars[b - 1] ?? '')) b--;
  s = chars.slice(a, b).join('');
  return s === '' ? null : s;
}

/** Chave aceita por price_summary: canônica e com 1 a 80 caracteres. */
export const isCanonicalKey = (key: unknown): key is string =>
  typeof key === 'string' && itemKey(key) === key && Array.from(key).length <= KEY_MAX;

/* ---------- unidade-base (D8) ---------- */

/** g → kg e ml → L (fator 1000); as outras unidades ficam como estão. */
export function baseUnit(unit: Unit): Unit {
  return unit === 'g' ? 'kg' : unit === 'ml' ? 'L' : unit;
}

const factor = (unit: Unit): 1 | 1000 => (unit === 'g' || unit === 'ml' ? 1000 : 1);

/** Preço por unidade-base (como o banco grava): R$/g × 1000 = R$/kg. */
export const basePriceCents = (unit: Unit, priceCents: number): number => priceCents * factor(unit);

/** Preço por unidade do item a partir do preço por unidade-base (meio-para-cima): R$/kg → R$/g. */
export function priceForUnit(unit: Unit, unitPriceCents: number): number {
  const f = factor(unit);
  return f === 1 ? unitPriceCents : Math.floor((unitPriceCents + f / 2) / f);
}

/**
 * O que o botão "Usar" do último preço pode fazer (QA-35). O preço do item é em centavos INTEIROS
 * por unidade do item; em g/ml, R$/kg só cabe exato se for múltiplo de 1000. "Usar" nunca
 * preenche um preço diferente do que a pessoa leu (nem 0 a partir de um preço > 0):
 *  - `fill`: cabe exato na unidade do item (kg/L/un… sempre; g/ml só com `% 1000 === 0`);
 *  - `convert`: não cabe em g/ml → "Usar em kg/L": troca a unidade e divide a quantidade por
 *    1000 (só se o resultado tiver até 3 casas e for uma quantidade válida);
 *  - `hint`: nem isso → só a dica "troque a unidade para kg/L".
 */
export type LastPriceUse =
  | { kind: 'fill'; priceCents: number }
  | { kind: 'convert'; unit: 'kg' | 'L'; quantity: number; priceCents: number }
  | { kind: 'hint'; unit: 'kg' | 'L' };

export function lastPriceUse(unit: Unit, quantity: number, unitPriceCents: number): LastPriceUse {
  const f = factor(unit);
  if (f === 1) return { kind: 'fill', priceCents: unitPriceCents };
  if (unitPriceCents % f === 0) return { kind: 'fill', priceCents: unitPriceCents / f };
  const base = baseUnit(unit) as 'kg' | 'L';
  // A quantidade tem até 3 casas: dividida por 1000, só fica em 3 casas se for inteira.
  if (!Number.isInteger(quantity)) return { kind: 'hint', unit: base };
  const converted = quantity / 1000;
  if (quantityProblem(converted, base) !== null) return { kind: 'hint', unit: base };
  return { kind: 'convert', unit: base, quantity: converted, priceCents: unitPriceCents };
}

/**
 * Valor da linha com o preço por unidade-base: quantidade (na unidade do item) convertida para
 * a base × preço, arredondado meio-para-cima. Em BigInt: o preço-base pode passar de 2³¹.
 */
export function lineFromBase(quantity: number, unit: Unit, unitPriceCents: number): number {
  const f = factor(unit);
  if (f === 1) return lineCents(quantity, unitPriceCents);
  const thousandths = BigInt(Math.round(quantity * 1000));
  const denominator = 1000n * BigInt(f);
  const value = (thousandths * BigInt(unitPriceCents) * 2n + denominator) / (2n * denominator);
  return Number(value);
}

/* ---------- RPCs de leitura (simulado e testes; o banco faz o mesmo) ---------- */

export const PRICE_SUMMARY_MAX_KEYS = 300;
export const SUGGESTIONS_MAX = 8;
export const SUGGESTION_PREFIX_MAX = 40;

/** Erro de entrada das RPCs de leitura (no banco: HTTP 400, SQLSTATE 22023). */
export class ReadInputError extends Error {}

const newerFirst = (a: PricePoint, b: PricePoint) => b.boughtAt.localeCompare(a.boughtAt) || b.id.localeCompare(a.id);

/** price_summary(keys): último preço geral e último por mercado, por chave + unidade-base. */
export function priceSummaryFrom(points: readonly PricePoint[], markets: readonly Market[], keys: readonly unknown[] | null): PriceSummaryRow[] {
  if (!keys || keys.length === 0) return [];
  if (keys.length > PRICE_SUMMARY_MAX_KEYS) throw new ReadInputError(`Envie no máximo ${PRICE_SUMMARY_MAX_KEYS} chaves.`);
  const wanted = new Set(keys.filter(isCanonicalKey));
  const live = new Map(markets.map((m) => [m.id, m.name]));
  const groups = new Map<string, PricePoint[]>();
  for (const p of points) {
    if (!wanted.has(p.nameKey)) continue;
    const id = `${p.nameKey}\u0000${p.baseUnit}`;
    const group = groups.get(id);
    if (group) group.push(p);
    else groups.set(id, [p]);
  }
  const nameOf = (p: PricePoint) => (p.marketId && live.has(p.marketId) ? (live.get(p.marketId) ?? null) : p.marketName);
  const rows: PriceSummaryRow[] = [];
  for (const group of groups.values()) {
    group.sort(newerFirst);
    const latest = group[0];
    if (!latest) continue;
    const perMarket = new Map<string, PricePoint>();
    for (const p of group) if (p.marketId && live.has(p.marketId) && !perMarket.has(p.marketId)) perMarket.set(p.marketId, p);
    rows.push({
      nameKey: latest.nameKey,
      baseUnit: latest.baseUnit,
      last: { unitPriceCents: latest.unitPriceCents, marketId: latest.marketId, marketName: nameOf(latest), boughtAt: latest.boughtAt, unit: latest.unit },
      markets: [...perMarket.values()].map((p) => ({
        marketId: p.marketId as string,
        marketName: nameOf(p),
        unitPriceCents: p.unitPriceCents,
        boughtAt: p.boughtAt,
      })),
    });
  }
  // Ordem do banco: por chave e unidade (collation "C" = ordem dos code units).
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((a, b) => cmp(a.nameKey, b.nameKey) || cmp(a.baseUnit, b.baseUnit));
}

/** item_suggestions(prefix): até 8 nomes já comprados (com preço) que começam com o texto. */
export function suggestionsFrom(points: readonly PricePoint[], prefix: string): ItemSuggestion[] {
  const length = Array.from(prefix).length;
  if (length < 1 || length > SUGGESTION_PREFIX_MAX) {
    throw new ReadInputError(`O texto da busca precisa ter de 1 a ${SUGGESTION_PREFIX_MAX} caracteres.`);
  }
  const key = itemKey(prefix);
  if (!key) return [];
  const groups = new Map<string, { latest: PricePoint; times: number }>();
  for (const p of points) {
    if (!p.nameKey.startsWith(key)) continue;
    const g = groups.get(p.nameKey);
    if (!g) groups.set(p.nameKey, { latest: p, times: 1 });
    else {
      g.times += 1;
      if (newerFirst(p, g.latest) < 0) g.latest = p;
    }
  }
  // Desempate igual ao banco (QA-36): vezes desc, última compra desc, depois a chave (collation "C").
  const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...groups.values()]
    .sort((a, b) => b.times - a.times || b.latest.boughtAt.localeCompare(a.latest.boughtAt) || byKey(a.latest.nameKey, b.latest.nameKey))
    .slice(0, SUGGESTIONS_MAX)
    .map(({ latest, times }) => ({ name: latest.name, unit: latest.unit, times, lastBoughtAt: latest.boughtAt }));
}

/* ---------- uso na tela (D4–D6) ---------- */

/** Índice das linhas do resumo por chave + unidade-base. */
export type PriceIndex = Map<string, PriceSummaryRow>;

export function indexPrices(rows: readonly PriceSummaryRow[]): PriceIndex {
  return new Map(rows.map((r) => [`${r.nameKey}\u0000${r.baseUnit}`, r]));
}

function rowFor(index: PriceIndex, item: Pick<ListItem, 'name' | 'unit'>): PriceSummaryRow | null {
  const key = itemKey(item.name);
  return key ? (index.get(`${key}\u0000${baseUnit(item.unit)}`) ?? null) : null;
}

export interface LastPrice extends PaidPrice {
  /** Unidade-base do preço (kg, L, un…). */
  baseUnit: Unit;
  /** true = é o último preço no mercado da lista; false = o último em qualquer mercado. */
  sameMarket: boolean;
}

/** D4: o último preço no mercado da lista; se não houver, o último em qualquer mercado. */
export function lastPriceFor(index: PriceIndex, item: Pick<ListItem, 'name' | 'unit'>, marketId: string | null | undefined): LastPrice | null {
  const row = rowFor(index, item);
  if (!row) return null;
  const inMarket = marketId ? row.markets.find((m) => m.marketId === marketId) : undefined;
  if (inMarket) return { ...inMarket, baseUnit: row.baseUnit, sameMarket: true };
  const { unit: _unit, ...last } = row.last;
  return { ...last, baseUnit: row.baseUnit, sameMarket: false };
}

/** D5: estimativa com o preço do item ou, sem ele, o último preço conhecido. */
export function estimateWithHistory(
  items: readonly ListItem[],
  index: PriceIndex,
  marketId: string | null | undefined,
): { cents: number; fromHistory: number } {
  let cents = 0;
  let fromHistory = 0;
  for (const item of items) {
    if (item.unavailable) continue; // "Não tem no mercado": fora do total
    if (item.priceCents !== null) {
      cents += lineCents(item.quantity, item.priceCents);
      continue;
    }
    const last = lastPriceFor(index, item, marketId);
    if (last) {
      cents += lineFromBase(item.quantity, item.unit, last.unitPriceCents);
      fromHistory += 1;
    }
  }
  return { cents, fromHistory };
}

export interface MarketComparison {
  marketId: string;
  marketName: string;
  /** Itens com preço conhecido nesse mercado. */
  covered: number;
  /** Soma de quantidade × último preço nesse mercado (só dos itens cobertos). */
  totalCents: number;
  /** Mais barato entre os de cobertura completa (D6). */
  cheapest: boolean;
}

export interface ItemComparison {
  item: ListItem;
  /** Mercado mais barato para o item (null = nenhum preço em mercado). */
  best: { marketId: string; marketName: string; unitPriceCents: number; baseUnit: Unit; lineCents: number } | null;
}

/**
 * D6: para cada mercado com algum preço conhecido, a soma e a cobertura. Ordem: maior cobertura,
 * depois menor total. "Mais barato" só entre os de cobertura completa (empate: todos ganham).
 */
export function compareMarkets(
  items: readonly ListItem[],
  index: PriceIndex,
  markets: readonly Market[],
): { markets: MarketComparison[]; items: ItemComparison[]; total: number; anyComplete: boolean } {
  const names = new Map(markets.map((m) => [m.id, m.name]));
  const byMarket = new Map<string, MarketComparison>();
  const perItem: ItemComparison[] = items.map((item) => {
    const row = rowFor(index, item);
    let best: ItemComparison['best'] = null;
    for (const price of row?.markets ?? []) {
      const name = names.get(price.marketId);
      if (name === undefined) continue; // mercado apagado depois do último resumo
      const line = lineFromBase(item.quantity, item.unit, price.unitPriceCents);
      const entry = byMarket.get(price.marketId) ?? { marketId: price.marketId, marketName: name, covered: 0, totalCents: 0, cheapest: false };
      entry.covered += 1;
      entry.totalCents += line;
      byMarket.set(price.marketId, entry);
      if (!best || line < best.lineCents) {
        best = { marketId: price.marketId, marketName: name, unitPriceCents: price.unitPriceCents, baseUnit: baseUnit(item.unit), lineCents: line };
      }
    }
    return { item, best };
  });
  const list = [...byMarket.values()].sort(
    (a, b) => b.covered - a.covered || a.totalCents - b.totalCents || a.marketName.localeCompare(b.marketName, 'pt-BR'),
  );
  const complete = list.filter((m) => m.covered === items.length && items.length > 0);
  const min = Math.min(...complete.map((m) => m.totalCents));
  for (const m of complete) m.cheapest = m.totalCents === min;
  return { markets: list, items: perItem, total: items.length, anyComplete: complete.length > 0 };
}
