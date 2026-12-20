// @ts-check
// Utilitários criptográficos (WebCrypto: igual no Deno e no Node ≥ 18).

/** SHA-256 hex. @param {string} text */
export async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Hash do IP com sal secreto (secret IP_HASH_SALT do Supabase; nunca no repositório).
 * HMAC-SHA-256 em vez de sha256(sal+ip): não sofre extensão de tamanho e
 * deixa claro o papel de chave do sal.
 * @param {string} ip @param {string} salt
 */
export async function hashIp(ip, salt) {
  const key = await globalThis.crypto.subtle.importKey(
    'raw', new TextEncoder().encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, new TextEncoder().encode(ip));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Sem 0/O/1/l/I para ditar sem confusão.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/**
 * Senha provisória forte: 16 caracteres em 4 grupos (≈ 92 bits), sorteio sem viés.
 * @param {(arr: Uint8Array) => Uint8Array} [getRandomValues]
 */
export function generateTempPassword(getRandomValues = (a) => globalThis.crypto.getRandomValues(a)) {
  const out = [];
  const limit = 256 - (256 % ALPHABET.length); // rejeição evita viés de módulo
  while (out.length < 16) {
    const bytes = getRandomValues(new Uint8Array(32));
    for (const b of bytes) {
      if (b < limit && out.length < 16) out.push(ALPHABET[b % ALPHABET.length]);
    }
  }
  return `${out.slice(0, 4).join('')}-${out.slice(4, 8).join('')}-${out.slice(8, 12).join('')}-${out.slice(12).join('')}`;
}

/**
 * Lê o payload de um JWT SEM verificar assinatura. Só usar DEPOIS que o GoTrue
 * validou o token (GET /auth/v1/user).
 * @param {string} token
 * @returns {Record<string, any>|null}
 */
export function decodeJwtPayload(token) {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const json = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    const payload = JSON.parse(json);
    return typeof payload === 'object' && payload !== null ? payload : null;
  } catch {
    return null;
  }
}

/**
 * Token aleatório (CSPRNG) em base64url, sem "=": 32 bytes => 43 caracteres.
 * Parte 4: token da sessão de quem recebe o link (só o sha256 vai ao banco).
 * @param {number} [bytes]
 * @param {(arr: Uint8Array) => Uint8Array} [getRandomValues]
 */
export function randomToken(bytes = 32, getRandomValues = (a) => globalThis.crypto.getRandomValues(a)) {
  const buf = getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
