// @ts-check
// Validação de entrada (mesmas regras do banco — migrations 0001/0004).
import { ApiError } from './errors.js';
import { COMMON_PASSWORDS_RAW } from './common-passwords.js';

export const EMAIL_DOMAIN = 'users.equilibrio-merk.invalid';
/** Igual ao CHECK profiles_username_format e ao regex do GoTrue (checkmail). */
export const USERNAME_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
export const USER_MIN_PASSWORD = 10;
export const ADMIN_MIN_PASSWORD = 14;
export const MAX_PASSWORD_BYTES = 72; // bcrypt ignora o resto
export const MESSAGE_MAX = 2000;
export const NICKNAME_MAX = 40;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SEQUENCES = ['abcdefghijklmnopqrstuvwxyz', '01234567890123456789', 'qwertyuiopasdfghjklzxcvbnm', '1q2w3e4r5t6y7u8i9o0p'];

/** @type {Set<string>|null} */
let commonSet = null;
export function isCommonPassword(/** @type {string} */ password) {
  commonSet ??= new Set(COMMON_PASSWORDS_RAW.split('\n'));
  return commonSet.has(password.toLowerCase());
}

/** Normaliza username (trim + minúsculas); null se inválido. @param {unknown} raw */
export function normalizeUsername(raw) {
  if (typeof raw !== 'string') return null;
  const u = raw.trim().toLowerCase();
  if (u.length < 3 || u.length > 30 || !USERNAME_RE.test(u)) return null;
  return u;
}

/** @param {string} username */
export const syntheticEmail = (username) => `${username}@${EMAIL_DOMAIN}`;

/** @param {unknown} raw */
export function requireUsername(raw) {
  const u = normalizeUsername(raw);
  if (!u) {
    throw new ApiError(
      'invalid_input',
      'Nome de usuário inválido: use de 3 a 30 letras minúsculas, números, ponto, _ ou - (sem ponto no começo, no fim ou dois seguidos).',
    );
  }
  return u;
}

/**
 * Política de senha. Lança weak_password com o motivo.
 * @param {unknown} password
 * @param {{ username?: string|null, min?: number }} [o]
 * @returns {string}
 */
export function requireStrongPassword(password, o = {}) {
  const min = o.min ?? USER_MIN_PASSWORD;
  if (typeof password !== 'string' || password.length === 0) throw new ApiError('invalid_input', 'Informe a senha.');
  if (password.length < min) throw new ApiError('weak_password', `A senha precisa ter pelo menos ${min} caracteres.`);
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    throw new ApiError('weak_password', 'A senha é longa demais (máximo de 72 bytes).');
  }
  const lower = password.toLowerCase();
  if (isCommonPassword(lower)) throw new ApiError('weak_password', 'Essa senha é muito comum. Escolha outra.');
  if (new Set(lower).size < 4) throw new ApiError('weak_password', 'A senha é repetitiva demais. Misture mais caracteres.');
  if (SEQUENCES.some((s) => s.includes(lower))) throw new ApiError('weak_password', 'A senha é uma sequência fácil. Escolha outra.');
  if (o.username && o.username.length >= 3 && lower.includes(o.username.toLowerCase())) {
    throw new ApiError('weak_password', 'A senha não pode conter o nome de usuário.');
  }
  return password;
}

/** Senha informada para conferência (login/confirmação): só tipo e tamanho. @param {unknown} v */
export function isPasswordShape(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= 256;
}

/** @param {unknown} v @param {string} [field] */
export function requireUuid(v, field = 'id') {
  if (typeof v !== 'string' || !UUID_RE.test(v.toLowerCase())) throw new ApiError('invalid_input', `Campo ${field} inválido.`);
  return v.toLowerCase();
}

/** Remove caracteres de controle (exceto quebra de linha/tab) e apara. @param {string} s */
export function cleanText(s) {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
}

/** @param {unknown} v @param {{ field: string, max: number, optional?: boolean }} o */
export function requireText(v, o) {
  if (v === undefined || v === null || (o.optional && typeof v === 'string' && cleanText(v) === '')) {
    if (o.optional) return null;
    throw new ApiError('invalid_input', `Preencha o campo ${o.field}.`);
  }
  if (typeof v !== 'string') throw new ApiError('invalid_input', `Campo ${o.field} inválido.`);
  const t = cleanText(v);
  if (t.length === 0) throw new ApiError('invalid_input', `Preencha o campo ${o.field}.`);
  if (t.length > o.max) throw new ApiError('invalid_input', `O campo ${o.field} aceita até ${o.max} caracteres.`);
  return t;
}

/** Honeypot: qualquer valor não vazio indica robô. @param {unknown} v */
export const isBot = (v) => v !== undefined && v !== null && v !== '';

/** @param {unknown} body @returns {Record<string, unknown>} */
export function requireObject(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new ApiError('invalid_input');
  return /** @type {Record<string, unknown>} */ (body);
}
