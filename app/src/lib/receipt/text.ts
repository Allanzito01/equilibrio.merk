import { formatBRL } from '../format';
import {
  BRAND,
  groupLabel,
  itemCountLabel,
  itemDetail,
  itemValue,
  MISSING_TITLE,
  NOT_FISCAL,
  RECEIPT_COLUMNS,
  THANKS,
  type Receipt,
} from './model';

/*
 * Texto do cupom em colunas fixas (fonte monoespaçada). Cada linha tem no máximo
 * `width` caracteres (pontos de código); valores ficam alinhados à direita. Emoji e
 * ideogramas ocupam 2 colunas em algumas fontes: aceitamos esse desalinhamento raro.
 */

export interface ReceiptLine {
  text: string;
  /** Negrito na imagem (marca e TOTAL). */
  strong?: boolean;
}

const len = (s: string) => Array.from(s).length;

/** Quebra o texto em linhas de até `width` colunas: por palavra; palavra maior que a linha é cortada. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ').filter(Boolean)) {
    const chars = Array.from(word);
    if (chars.length > width) {
      // Palavra gigante: completa a linha atual e corta o resto em pedaços.
      let rest = chars;
      if (current) {
        const room = width - len(current) - 1;
        if (room > 0) {
          lines.push(`${current} ${rest.slice(0, room).join('')}`);
          rest = rest.slice(room);
        } else {
          lines.push(current);
        }
        current = '';
      }
      while (rest.length > width) {
        lines.push(rest.slice(0, width).join(''));
        rest = rest.slice(width);
      }
      current = rest.join('');
      continue;
    }
    if (!current) current = word;
    else if (len(current) + 1 + chars.length <= width) current += ` ${word}`;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

/** Texto à esquerda e valor à direita na mesma linha; se não couber, o valor desce para a linha de baixo. */
export function columns(left: string, right: string, width: number): string[] {
  const gap = width - len(left) - len(right);
  if (gap >= 1) return [left + ' '.repeat(gap) + right];
  // Mantém o recuo do texto da esquerda nas linhas quebradas.
  const indent = /^ */.exec(left)?.[0] ?? '';
  const lines = wrap(left.slice(indent.length), width - indent.length).map((l) => indent + l);
  const last = lines[lines.length - 1] as string;
  if (width - len(last) - len(right) >= 1) {
    lines[lines.length - 1] = last + ' '.repeat(width - len(last) - len(right)) + right;
    return lines;
  }
  return [...lines, right.padStart(width)];
}

export function center(text: string, width: number): string[] {
  return wrap(text, width).map((line) => ' '.repeat(Math.floor((width - len(line)) / 2)) + line);
}

/** Rótulo seguido de valor que pode quebrar ("Mercado: Hortifrúti..."). */
const labelled = (label: string, value: string, width: number) => wrap(`${label}: ${value}`, width);

export function receiptLines(receipt: Receipt, width = RECEIPT_COLUMNS): ReceiptLine[] {
  const rule = '-'.repeat(width);
  const out: ReceiptLine[] = [];
  const push = (lines: string[], strong = false) => lines.forEach((text) => out.push(strong ? { text, strong } : { text }));

  push(center(BRAND, width), true);
  push(center('EXTRATO DA COMPRA', width));
  push([rule]);
  push(labelled('Mercado', receipt.marketName ?? 'não informado', width));
  push(labelled('Lista', receipt.listName, width));
  push(labelled('Data', receipt.dateLabel, width));
  push([rule]);
  push(columns('QTD × PREÇO', 'VALOR', width));
  receipt.groups.forEach((group, index) => {
    if (receipt.grouped) {
      if (index > 0) push(['']);
      push(wrap(`» ${groupLabel(group).toUpperCase()}`, width));
    }
    for (const item of group.items) {
      push(wrap(item.name, width));
      push(columns(`  ${itemDetail(item)}`, itemValue(item), width));
    }
    if (receipt.showSubtotals) push(columns(`Subtotal ${groupLabel(group)}`, formatBRL(group.subtotalCents), width));
  });
  push([rule]);
  push(columns('TOTAL', formatBRL(receipt.totalCents), width), true);
  push(columns('Itens', itemCountLabel(receipt.itemCount), width));
  if (receipt.limitCents !== null) {
    push(columns('Limite', formatBRL(receipt.limitCents), width));
    if (receipt.overLimit) push(columns('', 'passou do limite', width));
  }
  if (receipt.missing.length) {
    // 0020: o que não tinha no mercado, sem valor (não entra no total).
    push([rule]);
    push(columns(MISSING_TITLE, String(receipt.missing.length), width));
    for (const item of receipt.missing) {
      push(wrap(item.name, width));
      push([`  ${item.quantityLabel}`]);
    }
  }
  push([rule]);
  push(center(THANKS, width));
  push(center(NOT_FISCAL, width));
  return out;
}

/** Texto do cupom para copiar ou compartilhar (linhas sem espaços no fim). */
export function receiptText(receipt: Receipt, width = RECEIPT_COLUMNS): string {
  return receiptLines(receipt, width)
    .map((line) => line.text.trimEnd())
    .join('\n');
}
