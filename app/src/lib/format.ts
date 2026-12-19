const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

/** Formata centavos (inteiro) como moeda brasileira: 24700 → "R$ 247,00". */
export function formatBRL(cents: number): string {
  // Intl usa espaço não separável (U+00A0) após "R$"; normalizamos para espaço comum.
  return brl.format(cents / 100).replace(/\u00a0/g, ' ');
}
