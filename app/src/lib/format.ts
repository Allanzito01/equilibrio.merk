const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Formata centavos (inteiro) como moeda brasileira: 24700 → "R$ 247,00". */
export function formatBRL(cents: number): string {
  // Intl usa espaço não separável (U+00A0) após "R$"; normalizamos para espaço comum.
  return brl.format(cents / 100).replace(/\u00a0/g, ' ');
}

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const dateOnly = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short' });

/** "19/12/2026 08:00" (fuso do aparelho). Valor ausente → "nunca". */
export function formatDateTime(iso: string | null | undefined, empty = 'nunca'): string {
  if (!iso) return empty;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? empty : dateTime.format(d).replace(',', '');
}

export function formatDate(iso: string | null | undefined, empty = '—'): string {
  if (!iso) return empty;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? empty : dateOnly.format(d);
}
