import type { Unit } from '../api-types';
import { formatBRL } from '../format';
import { UNIT_LABEL } from './money';

const dayMonth = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });

/** "12/12" (fuso do aparelho). */
export function formatDayMonth(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dayMonth.format(d);
}

/** "R$ 8,99 / kg" — preço por unidade-base. */
export function formatUnitPrice(cents: number, unit: Unit): string {
  return `${formatBRL(cents)} / ${UNIT_LABEL[unit]}`;
}
