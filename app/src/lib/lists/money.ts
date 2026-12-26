import { UNITS, type ListItem, type Unit } from '../api-types';

/*
 * Cálculos e formatos da Parte 2. Dinheiro é SEMPRE inteiro em centavos.
 * O banco usa a mesma regra (docs/plano-parte-2.md): linha = round(qtd × preço), meio-para-cima.
 */

export const QUANTITY_MAX = 9999;
export const PRICE_MAX_CENTS = 99_999_999;
export const LIMIT_MAX_CENTS = 999_999_999;

/** Unidades que aceitam quantidade decimal (até 3 casas). */
export const DECIMAL_UNITS: ReadonlySet<Unit> = new Set<Unit>(['kg', 'g', 'L', 'ml']);

export const UNIT_LABEL: Record<Unit, string> = {
  un: 'un',
  kg: 'kg',
  g: 'g',
  L: 'L',
  ml: 'ml',
  pacote: 'pacote',
  caixa: 'caixa',
  duzia: 'dúzia',
  bandeja: 'bandeja',
};

export function isUnit(value: unknown): value is Unit {
  return typeof value === 'string' && (UNITS as readonly string[]).includes(value);
}

/** Quantidade em milésimos, sem erro de ponto flutuante (0.333 → 333). */
function thousandths(quantity: number): number {
  return Math.round(quantity * 1000);
}

/**
 * Valor da linha em centavos: quantidade × preço por unidade, arredondado meio-para-cima.
 * Ex.: 0,333 kg × R$ 12,99 = 432,567 → 433 centavos. Conta só com inteiros (cabe em 2^53).
 */
export function lineCents(quantity: number, priceCents: number): number {
  const product = thousandths(quantity) * priceCents; // em milésimos de centavo
  return Math.floor((product + 500) / 1000);
}

type PricedItem = Pick<ListItem, 'quantity' | 'priceCents' | 'checked' | 'unavailable'>;

/** Total do carrinho: itens MARCADOS que têm preço (um item em falta nunca está marcado). */
export function cartTotal(items: readonly PricedItem[]): number {
  return items.reduce((sum, i) => (i.checked && i.priceCents !== null ? sum + lineCents(i.quantity, i.priceCents) : sum), 0);
}

/** Estimativa: todos os itens que têm preço (marcados ou não), menos os "Não tem no mercado". */
export function estimateTotal(items: readonly PricedItem[]): number {
  return items.reduce((sum, i) => (i.priceCents !== null && !i.unavailable ? sum + lineCents(i.quantity, i.priceCents) : sum), 0);
}

/** Confere a regra da quantidade para a unidade; devolve a mensagem de erro ou null. */
export function quantityProblem(quantity: number, unit: Unit): string | null {
  if (!Number.isFinite(quantity) || quantity <= 0) return 'A quantidade precisa ser maior que zero.';
  if (quantity > QUANTITY_MAX) return `A quantidade pode ser no máximo ${QUANTITY_MAX}.`;
  if (DECIMAL_UNITS.has(unit)) {
    if (Math.abs(thousandths(quantity) - quantity * 1000) > 1e-6) return 'Use no máximo 3 casas decimais.';
  } else if (!Number.isInteger(quantity)) {
    return `Em "${UNIT_LABEL[unit]}" a quantidade precisa ser um número inteiro.`;
  }
  return null;
}

/** "1,5" ou "1.5" → 1.5; texto inválido → NaN. */
export function parseQuantity(text: string): number {
  const clean = text.trim().replace(',', '.');
  if (!/^\d{1,4}(\.\d{1,3})?$/.test(clean)) return Number.NaN;
  return Number(clean);
}

/**
 * Quantidade digitada → mensagem de erro (ou null se válida). Mesma regra no
 * editor do item e no "Adicionar item": número com vírgula ou ponto, até 3
 * casas só em kg/g/L/ml, maior que zero e até o teto da RPC.
 */
export function quantityInputProblem(text: string, unit: Unit): string | null {
  const quantity = parseQuantity(text);
  if (Number.isNaN(quantity)) return 'Digite um número, por exemplo 2 ou 1,5.';
  return quantityProblem(quantity, unit);
}

/** 1.5 → "1,5"; 2 → "2". */
export function formatQuantity(quantity: number): string {
  return String(Math.round(quantity * 1000) / 1000).replace('.', ',');
}

/**
 * Preço digitado em reais → centavos. Aceita "12", "12,9", "12,99", "1.234,56", "R$ 3,50".
 * Vazio → null (sem preço). Inválido → NaN.
 */
export function parsePriceCents(text: string): number | null {
  let clean = text.trim().replace(/^R\$\s*/i, '');
  if (!clean) return null;
  if (clean.includes(',')) clean = clean.replace(/\./g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(clean)) return Number.NaN;
  const [reais = '0', centavos = ''] = clean.split('.');
  const cents = Number(reais) * 100 + Number(centavos.padEnd(2, '0'));
  return cents;
}

/** Centavos → texto para o campo ("12,99"); null → "". */
export function priceInputValue(cents: number | null): string {
  if (cents === null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}
