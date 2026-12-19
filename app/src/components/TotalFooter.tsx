import { formatBRL } from '../lib/format';
import { LIMIT_LEVEL_LABEL, limitLevel, limitPercent } from '../lib/limit';
import { IconCheck, IconError, IconWarning } from './Icon';

export interface TotalFooterProps {
  totalCents: number;
  limitCents: number;
}

const LEVEL_ICON = { ok: IconCheck, warning: IconWarning, over: IconError } as const;

/**
 * Rodapé do total da compra. A cor nunca é a única pista: o texto diz o nível
 * ("perto do limite") e há um ícone diferente para cada faixa.
 */
export function TotalFooter({ totalCents, limitCents }: TotalFooterProps) {
  const percent = limitPercent(totalCents, limitCents);
  const level = limitLevel(percent);
  const Icon = LEVEL_ICON[level];
  const barWidth = `${Math.min(percent, 100)}%`;

  return (
    <section className={`total-footer total-footer--${level}`} aria-label="Total da compra">
      <div className="total-footer__inner">
        <div className="total-footer__row">
          <p className="total-footer__total">
            Total <span data-testid="total-value">{formatBRL(totalCents)}</span>
          </p>
          <p className="total-footer__limit">
            Limite <span data-testid="limit-value">{formatBRL(limitCents)}</span>
          </p>
        </div>
        <div className="total-footer__meter" aria-hidden="true">
          <div className="total-footer__bar" style={{ width: barWidth }} />
        </div>
        <p className="total-footer__status" role="status">
          <Icon />
          <span>
            {percent}% do limite — {LIMIT_LEVEL_LABEL[level]}
          </span>
        </p>
      </div>
    </section>
  );
}
