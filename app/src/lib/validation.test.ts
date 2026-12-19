import { describe, expect, it } from 'vitest';
import { normalizeUsername, validatePassword, validateUsername } from './validation';

describe('validateUsername (regra do GoTrue / contrato)', () => {
  it.each(['ana', 'ana.souza', 'a_b-c', 'joao.da.silva', 'x9z', 'a'.repeat(30)])('aceita %s', (u) => {
    expect(validateUsername(u)).toBeNull();
  });

  it('normaliza para minúsculo e sem espaços nas pontas', () => {
    expect(normalizeUsername('  Ana.Souza ')).toBe('ana.souza');
    expect(validateUsername('  Ana.Souza ')).toBeNull();
  });

  it.each([
    ['', 'Informe'],
    ['ab', 'de 3 a 30'],
    ['a'.repeat(31), 'de 3 a 30'],
    ['.ana', 'ponto'],
    ['ana.', 'ponto'],
    ['an..a', 'ponto'],
    ['ana souza', 'letras'],
    ['joão', 'letras'],
    ['ana@x', 'letras'],
  ])('recusa "%s"', (u, trecho) => {
    expect(validateUsername(u)).toContain(trecho);
  });
});

describe('validatePassword', () => {
  it('exige ao menos 10 caracteres', () => {
    expect(validatePassword('')).toContain('Informe');
    expect(validatePassword('123456789')).toContain('10');
    expect(validatePassword('1234567890')).toBeNull();
  });

  it('no máximo 72 bytes (limite do bcrypt; acentos contam 2)', () => {
    expect(validatePassword('a'.repeat(72))).toBeNull();
    expect(validatePassword('a'.repeat(73))).toContain('72');
    expect(validatePassword('é'.repeat(37))).toContain('72');
  });

  it('aceita mínimo maior (admin = 14)', () => {
    expect(validatePassword('1234567890', 14)).toContain('14');
  });
});
