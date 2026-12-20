import { useEffect, useId, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import type { ItemSuggestion } from '../../lib/api-types';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { UNIT_LABEL } from '../../lib/lists/money';
import { Field } from '../Field';

/** Espera depois da última tecla antes de pedir sugestões. */
export const SUGGEST_DELAY_MS = 250;

export interface ItemNameComboboxProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Escolheu uma sugestão: preenche o nome e a unidade (a quantidade fica como está). */
  onChoose: (suggestion: ItemSuggestion) => void;
  inputRef?: Ref<HTMLInputElement>;
  error?: string | null;
  placeholder?: string;
  maxLength?: number;
}

/**
 * Nome do item com sugestões de itens já comprados (Parte 3, D7) — combobox do ARIA 1.2: o foco
 * fica no campo; setas mudam a opção ativa (aria-activedescendant); Enter escolhe a ativa
 * (sem opção ativa, Enter envia o formulário); Esc fecha. Sem internet, não aparece nada.
 */
export function ItemNameCombobox({ label, value, onChange, onChoose, inputRef, error, placeholder, maxLength }: ItemNameComboboxProps) {
  const store = useListsStore();
  const { online } = useListsState();
  const listId = useId();
  const [options, setOptions] = useState<ItemSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  /** Só busca depois que a pessoa digita (não ao escolher uma sugestão nem ao limpar). */
  const [typed, setTyped] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const query = value.trim();
    const id = ++request.current;
    if (!typed || !online || !query) return; // a lista some pelo `visible` abaixo
    const timer = setTimeout(() => {
      void store.suggest(query).then((found) => {
        if (id !== request.current) return; // resposta de uma busca antiga
        setOptions(found);
        setOpen(found.length > 0);
        setActive(-1);
      });
    }, SUGGEST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value, typed, online, store]);

  const visible = open && typed && online && value.trim() !== '' && options.length > 0;

  const choose = (suggestion: ItemSuggestion) => {
    setTyped(false);
    setOpen(false);
    setActive(-1);
    onChoose(suggestion);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (!options.length) return;
      event.preventDefault();
      setOpen(true);
      setActive((i) => (visible ? (i + 1) % options.length : 0));
    } else if (event.key === 'ArrowUp') {
      if (!visible) return;
      event.preventDefault();
      setActive((i) => (i <= 0 ? options.length - 1 : i - 1));
    } else if (event.key === 'Enter') {
      const chosen = visible && active >= 0 ? options[active] : undefined;
      if (chosen) {
        event.preventDefault();
        choose(chosen);
      } else setOpen(false);
    } else if (event.key === 'Escape') {
      if (visible) {
        event.preventDefault();
        setOpen(false);
        setActive(-1);
      }
    }
  };

  const optionId = (i: number) => `${listId}-op-${i}`;

  return (
    <div className="combo">
      <Field
        inputRef={inputRef}
        label={label}
        placeholder={placeholder}
        value={value}
        maxLength={maxLength}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={visible}
        aria-controls={listId}
        aria-activedescendant={visible && active >= 0 ? optionId(active) : undefined}
        onChange={(e) => {
          setTyped(true);
          onChange(e.target.value);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        error={error}
      />
      <div id={listId} role="listbox" aria-label="Sugestões de itens já comprados" className="combo__list" hidden={!visible}>
        {visible &&
          options.map((option, i) => (
            <div
              key={`${option.name}-${option.unit}`}
              id={optionId(i)}
              role="option"
              tabIndex={-1} // o foco fica no campo (aria-activedescendant)
              aria-selected={i === active}
              className={i === active ? 'combo__option combo__option--active' : 'combo__option'}
              // mousedown: escolhe antes do blur do campo fechar a lista
              onMouseDown={(e) => {
                e.preventDefault();
                choose(option);
              }}
            >
              <span><bdi>{option.name}</bdi></span>
              <span className="combo__unit">{UNIT_LABEL[option.unit]}</span>
            </div>
          ))}
      </div>
      <span className="sr-only" role="status">
        {visible ? (options.length === 1 ? '1 sugestão. Use as setas para escolher.' : `${options.length} sugestões. Use as setas para escolher.`) : ''}
      </span>
    </div>
  );
}
