import { describe, expect, it } from 'vitest';
import type { ApiErrorCode } from './api-types';
import { ERROR_TEXT, friendlyError } from './errors';
import { passwordChecks } from './password';

const CODES: ApiErrorCode[] = ['invalid_input', 'invalid_credentials', 'locked', 'pending_approval', 'account_disabled', 'rate_limited', 'forbidden', 'weak_password', 'username_taken', 'must_change_password', 'internal'];

describe('friendlyError', () => {
  it('todo código do contrato tem texto simples em pt-BR', () => {
    for (const code of CODES) expect(ERROR_TEXT[code].length).toBeGreaterThan(10);
  });
  it('usa a explicação do servidor quando é mais específica', () => {
    expect(friendlyError({ code: 'weak_password', message: 'A nova senha precisa ser diferente da atual.' })).toBe(
      'A nova senha precisa ser diferente da atual.',
    );
  });
  it('para credenciais, sempre a mesma mensagem (não revela se o usuário existe)', () => {
    expect(friendlyError({ code: 'invalid_credentials', message: 'qualquer coisa' })).toBe('Usuário ou senha incorretos.');
  });
  it('limite de tentativas usa o motivo específico do servidor', () => {
    expect(friendlyError({ code: 'rate_limited', message: 'Limite de 5 mensagens por hora. Tente mais tarde.' })).toBe(
      'Limite de 5 mensagens por hora. Tente mais tarde.',
    );
  });
  it('mensagem vazia ou enorme cai no texto padrão', () => {
    expect(friendlyError({ code: 'invalid_input', message: '' })).toBe(ERROR_TEXT.invalid_input);
    expect(friendlyError({ code: 'invalid_input', message: 'x'.repeat(500) })).toBe(ERROR_TEXT.invalid_input);
  });
});

describe('passwordChecks', () => {
  it('avalia tamanho, nome de usuário e variedade (mesmas regras do servidor)', () => {
    const ok = (p: string, u = 'ana', min?: number) => Object.fromEntries(passwordChecks(p, u, min).map((c) => [c.id, c.ok]));
    expect(ok('curta')).toEqual({ length: false, 'not-username': true, variety: true });
    expect(ok('ana-1234567')).toMatchObject({ length: true, 'not-username': false });
    expect(ok('aaaaaaaaaaaa')).toMatchObject({ variety: false });
    expect(ok('abababababab')).toMatchObject({ variety: false });
    expect(ok('boa-senha-forte')).toEqual({ length: true, 'not-username': true, variety: true });
    expect(ok('boa-senha-forte', 'ana', 16).length).toBe(false);
  });
});
