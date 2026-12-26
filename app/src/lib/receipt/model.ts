import type { Purchase } from '../api-types';
import { formatBRL, formatDateTime } from '../format';
import { formatQuantity, UNIT_LABEL } from '../lists/money';

/*
 * Extrato da compra, no formato de cupom de impressora térmica.
 * Um único modelo alimenta as três saídas: a tela (Receipt), o texto de 32 colunas
 * (receiptLines/receiptText) e a imagem PNG (receiptPng). Usa só o retrato da compra
 * guardado em `purchases`: nada é buscado no servidor e nada muda no banco.
 */

export const BRAND = 'equilibrio.merk';
export const THANKS = 'Obrigado pela preferência!';
export const NOT_FISCAL = 'Não é documento fiscal';
/** Largura do cupom em colunas (impressora térmica de 58 mm). */
export const RECEIPT_COLUMNS = 32;

export interface ReceiptItem {
  name: string;
  /** "1,5 kg", "2 pacote". */
  quantityLabel: string;
  unitPriceCents: number | null;
  lineCents: number;
}

/** 0020: item "Não tem no mercado" — vai sem valor, na seção NÃO ENCONTRADOS. */
export interface ReceiptMissing {
  name: string;
  quantityLabel: string;
}

export interface ReceiptGroup {
  /** Nome da sublista; null = itens sem sublista. */
  name: string | null;
  items: ReceiptItem[];
  subtotalCents: number;
}

export interface Receipt {
  listName: string;
  marketName: string | null;
  finishedAt: string;
  /** "05/12/2026 08:00", no fuso do aparelho. */
  dateLabel: string;
  groups: ReceiptGroup[];
  /** Há pelo menos 1 sublista: a tela e o texto mostram o nome de cada grupo. */
  grouped: boolean;
  /** Subtotal por sublista só quando há mais de 1 grupo (com 1 só, ele repetiria o total). */
  showSubtotals: boolean;
  totalCents: number;
  /** Itens comprados (sem os não encontrados). */
  itemCount: number;
  limitCents: number | null;
  overLimit: boolean;
  /** Não encontrados no mercado, na ordem do retrato (vazio em compras de antes da 0020). */
  missing: ReceiptMissing[];
}

export const NO_SECTION = 'Sem sublista';
export const MISSING_TITLE = 'NÃO ENCONTRADOS';

/** Tira caracteres de controle e de direção do texto e junta espaços repetidos. */
export function cleanText(text: string): string {
  return text
    .replace(/[\p{Cc}\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildReceipt(purchase: Purchase): Receipt {
  const groups: ReceiptGroup[] = [];
  const missing: ReceiptMissing[] = [];
  const quantityLabel = (item: Purchase['items'][number]) => `${formatQuantity(item.quantity)} ${UNIT_LABEL[item.unit]}`;
  for (const item of purchase.items) {
    if (item.unavailable === true) {
      missing.push({ name: cleanText(item.name), quantityLabel: quantityLabel(item) });
      continue;
    }
    const section = item.section ? cleanText(item.section) || null : null;
    let group = groups.find((g) => g.name === section);
    if (!group) {
      group = { name: section, items: [], subtotalCents: 0 };
      groups.push(group);
    }
    group.items.push({
      name: cleanText(item.name),
      quantityLabel: quantityLabel(item),
      unitPriceCents: item.price_cents,
      lineCents: item.price_cents === null ? 0 : item.line_cents,
    });
    if (item.price_cents !== null) group.subtotalCents += item.line_cents;
  }
  const limitCents = purchase.limitCents !== null && purchase.limitCents > 0 ? purchase.limitCents : null;
  return {
    listName: cleanText(purchase.listName),
    marketName: purchase.marketName ? cleanText(purchase.marketName) || null : null,
    finishedAt: purchase.finishedAt,
    dateLabel: formatDateTime(purchase.finishedAt, '—'),
    groups,
    grouped: groups.some((g) => g.name !== null),
    showSubtotals: groups.length > 1,
    totalCents: purchase.totalCents,
    itemCount: purchase.items.length - missing.length,
    limitCents,
    overLimit: limitCents !== null && purchase.totalCents > limitCents,
    missing,
  };
}

export const groupLabel = (group: ReceiptGroup) => group.name ?? NO_SECTION;
export const itemCountLabel = (n: number) => (n === 1 ? '1 item' : `${n} itens`);
/** "2 pacote × R$ 5,00" ou "1 un · sem preço". */
export const itemDetail = (item: ReceiptItem) =>
  item.unitPriceCents === null ? `${item.quantityLabel} · sem preço` : `${item.quantityLabel} × ${formatBRL(item.unitPriceCents)}`;
export const itemValue = (item: ReceiptItem) => (item.unitPriceCents === null ? '—' : formatBRL(item.lineCents));

/** Título do compartilhamento: "Extrato · Compra do mês". */
export const receiptTitle = (receipt: Receipt) => `Extrato · ${receipt.listName}`;

/** Nome do arquivo PNG: "extrato-2026-12-05.png" (data local da compra). */
export function receiptFileName(receipt: Receipt): string {
  const d = new Date(receipt.finishedAt);
  if (Number.isNaN(d.getTime())) return 'extrato.png';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `extrato-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.png`;
}
