import { formatBRL } from '../lib/format';
import { LIMIT_LEVEL_LABEL, limitLevel, limitPercent } from '../lib/limit';
import { IconCheck, IconError, IconWarning } from './Icon';

export interface TotalFooterProps {
  /** Total do carrinho (itens marcados com preço). */
  totalCents: number;
  /** Limite de gasto; null = sem limite (sem barra). */
  limitCents: number | null;
  /** Estimativa da lista inteira (todos os itens com preço). Omitida = não mostra. */
  estimateCents?: number;
  /** Rótulo do total (padrão "Total"). */
  totalLabel?: string;
  /** Parte 3: de onde vem parte da estimativa (ex.: "inclui 3 preços do histórico"). */
  estimateNote?: string;
}

const LEVEL_ICON = { ok: IconCheck, warning: IconWarning, over: IconError } as const;

/**
 * Rodapé do total da compra. A cor nunca é a única pista: o texto diz o nível
 * ("perto do limite") e há um ícone diferente para cada faixa.
 */
export function TotalFooter({ totalCents, limitCents, estimateCents, totalLabel = 'Total', estimateNote }: TotalFooterProps) {
  const hasLimit = limitCents !== null && limitCents > 0;
  const percent = hasLimit ? limitPercent(totalCents, limitCents) : 0;
  const level = hasLimit ? limitLevel(percent) : 'ok';
  const Icon = LEVEL_ICON[level];
  const barWidth = `${Math.min(percent, 100)}%`;

  return (
    <section className={`total-footer total-footer--${level}`} aria-label="Total da compra">
      <div className="total-footer__inner">
        <div className="total-footer__row">
          <p className="total-footer__total">
            {totalLabel} <span data-testid="total-value">{formatBRL(totalCents)}</span>
          </p>
          {hasLimit ? (
            <p className="total-footer__limit">
              Limite <span data-testid="limit-value">{formatBRL(limitCents)}</span>
            </p>
          ) : (
            <p className="total-footer__limit">Sem limite de gasto</p>
          )}
        </div>
        {hasLimit && (
          <>
            <div className="total-footer__meter" aria-hidden="true">
              <div className="total-footer__bar" style={{ width: barWidth }} />
            </div>
            <p className="total-footer__status" role="status" data-level={level}>
              <Icon />
              <span>
                {percent}% do limite — {LIMIT_LEVEL_LABEL[level]}
              </span>
            </p>
          </>
        )}
        {estimateCents !== undefined && (
          <p className="total-footer__estimate">
            Estimativa da lista: <strong data-testid="estimate-value">{formatBRL(estimateCents)}</strong>
            {estimateNote && (
              <span className="total-footer__estimate-note" data-testid="estimate-note">
                {' '}
                ({estimateNote})
              </span>
            )}
          </p>
        )}
      </div>
    </section>
  );
}
