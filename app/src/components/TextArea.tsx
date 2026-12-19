import { useId, type TextareaHTMLAttributes } from 'react';
import { IconError } from './Icon';

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'id'> {
  label: string;
  hint?: string;
  error?: string | null;
  /** Mostra "123 de 2000" (requer maxLength e value controlado). */
  showCount?: boolean;
}

export function TextArea({ label, hint, error, showCount = false, maxLength, value, className, ...rest }: TextAreaProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const countId = `${id}-count`;
  const length = typeof value === 'string' ? value.length : 0;
  const describedBy =
    [hint ? hintId : null, showCount && maxLength ? countId : null, error ? errorId : null].filter(Boolean).join(' ') ||
    undefined;
  return (
    <div className={['field', error ? 'field--invalid' : null, className].filter(Boolean).join(' ')}>
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {hint && (
        <span className="field__hint" id={hintId}>
          {hint}
        </span>
      )}
      <div className="field__control">
        <textarea
          id={id}
          className="field__input field__textarea"
          maxLength={maxLength}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          {...rest}
        />
      </div>
      {showCount && maxLength && (
        <span className="field__hint field__count" id={countId}>
          {length} de {maxLength} caracteres
        </span>
      )}
      {error && (
        <span className="field__error" id={errorId}>
          <IconError width={18} height={18} />
          {error}
        </span>
      )}
    </div>
  );
}
