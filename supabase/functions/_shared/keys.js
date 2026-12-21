// @ts-check
// Chaves de API do Supabase usadas pelo servidor (Edge Functions e scripts).
//
// De onde vêm (o primeiro que existir):
//   chave de serviço: EQ_SERVICE_KEY (a secret key nova, sb_secret_…)
//                     → SUPABASE_SERVICE_ROLE_KEY (injetada pelo runtime; JWT legada)
//   chave pública:    EQ_ANON_KEY (a publishable key, sb_publishable_…)
//                     → SUPABASE_ANON_KEY (injetada pelo runtime; JWT legada)
// O prefixo SUPABASE_ é reservado aos secrets que o Supabase injeta; por isso EQ_.
//
// Como vão no HTTP (https://supabase.com/docs/guides/api/api-keys e
// .../getting-started/migrating-to-new-api-keys):
//   - sb_secret_/sb_publishable_ NÃO são JWT: vão SÓ no header `apikey`. O gateway
//     não aceita essas chaves no `Authorization: Bearer` (só se o valor for igual ao
//     apikey, e aí o banco recusa porque não é JWT). A secret key vira o papel
//     service_role; a publishable, anon.
//   - As chaves legadas (JWT) seguem como sempre: `apikey` + `Authorization: Bearer`.
// A decisão é só pelo prefixo. Nenhum código decodifica a chave de serviço.

/** Prefixos das chaves novas (opacas, não JWT). */
const OPAQUE_KEY_RE = /^sb_(secret|publishable)_/;

/** Chave nova (sb_secret_/sb_publishable_)? @param {string} key */
export const isOpaqueKey = (key) => OPAQUE_KEY_RE.test(key);

/**
 * Headers que autenticam o servidor com uma chave de API.
 * @param {string} key
 * @returns {Record<string, string>}
 */
export function keyHeaders(key) {
  return isOpaqueKey(key) ? { apikey: key } : { apikey: key, Authorization: `Bearer ${key}` };
}

/** Nomes das variáveis, na ordem de preferência. */
export const SERVICE_KEY_VARS = /** @type {const} */ (['EQ_SERVICE_KEY', 'SUPABASE_SERVICE_ROLE_KEY']);
export const ANON_KEY_VARS = /** @type {const} */ (['EQ_ANON_KEY', 'SUPABASE_ANON_KEY']);

/**
 * @param {Record<string, string|undefined>} env
 * @param {readonly string[]} names
 * @returns {{ value: string|undefined, from: string|null }}
 */
function pick(env, names) {
  for (const n of names) {
    const v = (env[n] ?? '').trim();
    if (v) return { value: v, from: n };
  }
  return { value: undefined, from: null };
}

/**
 * Escolhe as chaves do ambiente (EQ_* primeiro; SUPABASE_* como fallback).
 * @param {Record<string, string|undefined>} env
 */
export function resolveKeys(env) {
  const service = pick(env, SERVICE_KEY_VARS);
  const anon = pick(env, ANON_KEY_VARS);
  return { serviceKey: service.value, serviceFrom: service.from, anonKey: anon.value, anonFrom: anon.from };
}
