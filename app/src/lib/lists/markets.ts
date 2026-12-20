import { charLength, cleanName, MARKET_NAME_MAX, MARKET_NOTE_MAX } from './ops';

/** Mesmas regras do banco (nome 1–40, observação até 80); devolve as mensagens de erro. */
export function marketFormErrors(name: string, note: string): { name?: string; note?: string } {
  const errors: { name?: string; note?: string } = {};
  const cleanedName = cleanName(name);
  if (!cleanedName) errors.name = 'Informe o nome do mercado, por exemplo "Mercado do bairro".';
  else if (charLength(cleanedName) > MARKET_NAME_MAX) errors.name = `O nome pode ter no máximo ${MARKET_NAME_MAX} caracteres.`;
  if (charLength(cleanName(note)) > MARKET_NOTE_MAX) errors.note = `A observação pode ter até ${MARKET_NOTE_MAX} caracteres.`;
  return errors;
}
