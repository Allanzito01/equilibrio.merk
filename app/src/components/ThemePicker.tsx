import { useId } from 'react';
import { setThemeChoice, useThemeChoice, type ThemeChoice } from '../lib/theme';

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'auto', label: 'Automático' },
  { value: 'light', label: 'Claro' },
  { value: 'dark', label: 'Escuro' },
];

/**
 * Escolha do tema: Automático (igual ao celular) · Claro · Escuro. Radios nativos com cara de
 * seletor segmentado (setas trocam a opção, leitor de tela anuncia "1 de 3"). Salvo neste aparelho.
 */
export function ThemePicker({ legend = 'Tema' }: { legend?: string }) {
  const choice = useThemeChoice();
  const name = useId();
  const descId = `${name}-desc`;
  return (
    <fieldset className="theme-picker" aria-describedby={descId}>
      <legend className="field__label">{legend}</legend>
      <div className="theme-picker__options">
        {OPTIONS.map((o) => (
          <label key={o.value} className="theme-picker__option">
            <input type="radio" name={name} value={o.value} checked={choice === o.value} onChange={() => setThemeChoice(o.value)} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      <p className="meta" id={descId}>
        Automático segue o tema do celular. Fica salvo só neste aparelho.
      </p>
    </fieldset>
  );
}

/** Card "Aparência" de Minha conta. */
export function AppearanceSection() {
  return (
    <section className="card stack-sm" aria-labelledby="sec-aparencia">
      <h2 className="card__title" id="sec-aparencia">
        Aparência
      </h2>
      <ThemePicker />
    </section>
  );
}

/** Link discreto na tela de entrada: abre a mesma escolha. */
export function ThemeDisclosure() {
  const choice = useThemeChoice();
  const current = OPTIONS.find((o) => o.value === choice)?.label ?? 'Automático';
  return (
    <details className="theme-disclosure">
      <summary>Aparência: {current}</summary>
      <ThemePicker />
    </details>
  );
}
