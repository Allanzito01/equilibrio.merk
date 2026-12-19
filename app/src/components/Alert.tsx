import type { ReactNode } from 'react';
import { IconCheck, IconError, IconInfo, IconWarning } from './Icon';

export type AlertVariant = 'info' | 'success' | 'warning' | 'error';

const ICONS = { info: IconInfo, success: IconCheck, warning: IconWarning, error: IconError } as const;

export interface AlertProps {
  variant?: AlertVariant;
  title?: string;
  children?: ReactNode;
  /** "polite" (padrão) anuncia sem interromper; "assertive" para erros que exigem ação. */
  live?: 'polite' | 'assertive' | 'off';
}

export function Alert({ variant = 'info', title, children, live }: AlertProps) {
  const Icon = ICONS[variant];
  const politeness = live ?? (variant === 'error' ? 'assertive' : 'polite');
  const role = politeness === 'off' ? undefined : politeness === 'assertive' ? 'alert' : 'status';
  return (
    <div className={`alert alert--${variant}`} role={role}>
      <Icon className="alert__icon" />
      <div className="alert__body">
        {title && <strong className="alert__title">{title}</strong>}
        {children}
      </div>
    </div>
  );
}
