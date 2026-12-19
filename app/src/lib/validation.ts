/*
 * Regras de entrada compartilhadas com o backend (Contrato técnico — Partes 0 e 1).
 * O servidor SEMPRE revalida; aqui é só para orientar o usuário antes de enviar.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;
/** Segmentos de [a-z0-9_-] separados por ponto único: sem ponto no início/fim e sem "..". */
export const USERNAME_PATTERN = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;

export const PASSWORD_MIN = 10;
export const ADMIN_PASSWORD_MIN = 14;
/** Limite do bcrypt usado pelo Supabase. */
export const PASSWORD_MAX_BYTES = 72;

/** O usuário digita como quiser; guardamos minúsculo e sem espaços nas pontas. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

/** Retorna a mensagem de erro em pt-BR, ou null se o nome de usuário for válido. */
export function validateUsername(raw: string): string | null {
  const value = normalizeUsername(raw);
  if (value.length === 0) return 'Informe o nome de usuário.';
  if (value.length < USERNAME_MIN || value.length > USERNAME_MAX) {
    return `O nome de usuário deve ter de ${USERNAME_MIN} a ${USERNAME_MAX} caracteres.`;
  }
  if (!USERNAME_PATTERN.test(value)) {
    return 'Use só letras sem acento, números, ponto, hífen ou sublinhado. O ponto não pode ficar no início, no fim nem repetido.';
  }
  return null;
}

/** Validação local de tamanho; a lista de senhas comuns é conferida no servidor. */
export function validatePassword(password: string, min: number = PASSWORD_MIN): string | null {
  if (password.length === 0) return 'Informe a senha.';
  if (password.length < min) return `A senha deve ter pelo menos ${min} caracteres.`;
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) {
    return 'A senha está longa demais: use no máximo 72 caracteres (menos, se tiver acentos).';
  }
  return null;
}
