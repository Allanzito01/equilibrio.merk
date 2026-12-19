import type { InputHTMLAttributes, ReactNode } from 'react';

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
  description?: ReactNode;
}

/** Caixa de seleção grande; a linha inteira (≥ 48px) é área de toque. */
export function Checkbox({ label, description, className, ...rest }: CheckboxProps) {
  return (
    <label className={['checkbox', className].filter(Boolean).join(' ')}>
      <input type="checkbox" className="checkbox__input" {...rest} />
      <span className="checkbox__text">
        {label}
        {description && <span className="checkbox__desc">{description}</span>}
      </span>
    </label>
  );
}
