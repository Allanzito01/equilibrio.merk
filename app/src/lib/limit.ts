/**
 * Nível do gasto em relação ao limite da compra.
 * Faixas provisórias (a Parte 2 pode ajustar): abaixo de 80% verde, 80–99% amarelo, 100%+ vermelho.
 */
export type LimitLevel = 'ok' | 'warning' | 'over';

export const WARNING_FROM_PERCENT = 80;

export function limitPercent(totalCents: number, limitCents: number): number {
  if (limitCents <= 0) return 0;
  return Math.floor((totalCents / limitCents) * 100);
}

export function limitLevel(percent: number): LimitLevel {
  if (percent >= 100) return 'over';
  if (percent >= WARNING_FROM_PERCENT) return 'warning';
  return 'ok';
}

export const LIMIT_LEVEL_LABEL: Record<LimitLevel, string> = {
  ok: 'dentro do limite',
  warning: 'perto do limite',
  over: 'acima do limite',
};
