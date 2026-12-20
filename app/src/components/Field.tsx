import { useId, useState, type InputHTMLAttributes, type Ref } from 'react';
import { IconError } from './Icon';

export interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  label: string;
  hint?: string;
  error?: string | null;
  /** Para senhas: mostra botão "Mostrar/Ocultar". */
  revealable?: boolean;
  /** Referência ao <input> (ex.: devolver o foco depois de enviar). */
  inputRef?: Ref<HTMLInputElement>;
}

export function Field({
  label,
  hint,
  error,
  revealable = false,
  inputRef,
  type = 'text',
  className,
  'aria-describedby': extraDescribedBy,
  ...rest
}: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const [revealed, setRevealed] = useState(false);
  const describedBy =
    [hint ? hintId : null, extraDescribedBy ?? null, error ? errorId : null].filter(Boolean).join(' ') || undefined;
  const inputType = revealable && revealed ? 'text' : type;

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
        <input
          ref={inputRef}
          id={id}
          className="field__input"
          type={inputType}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          {...rest}
        />
        {revealable && (
          <button
            type="button"
            className="field__toggle"
            aria-pressed={revealed}
            aria-label={revealed ? `Ocultar ${label.toLowerCase()}` : `Mostrar ${label.toLowerCase()}`}
            onClick={() => setRevealed((v) => !v)}
          >
            {revealed ? 'Ocultar' : 'Mostrar'}
          </button>
        )}
      </div>
      {error && (
        <span className="field__error" id={errorId}>
          <IconError width={18} height={18} />
          {error}
        </span>
      )}
    </div>
  );
}
