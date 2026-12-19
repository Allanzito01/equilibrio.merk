import { PASSWORD_MIN } from './validation';

export interface PasswordCheck {
  id: 'length' | 'not-username' | 'variety';
  label: string;
  ok: boolean;
}

/**
 * Regras mostradas enquanto a pessoa digita (as mesmas do servidor, docs/api.md).
 * Senhas comuns e sequências (ex.: "abcdefghij") são conferidas no servidor.
 */
export function passwordChecks(password: string, username: string, min: number = PASSWORD_MIN): PasswordCheck[] {
  const user = username.trim().toLowerCase();
  return [
    { id: 'length', label: `Pelo menos ${min} caracteres`, ok: password.length >= min },
    {
      id: 'not-username',
      label: 'Diferente do nome de usuário',
      ok: password.length > 0 && (!user || !password.toLowerCase().includes(user)),
    },
    { id: 'variety', label: 'Pelo menos 4 caracteres diferentes', ok: new Set(password).size >= 4 },
  ];
}
