// @ts-check
// QA-01 (preparado, DESLIGADO por padrão): CAPTCHA (Cloudflare Turnstile).
// Liga só com CAPTCHA_ENABLED=true (decisão do dono; ver docs/security.md §3.7).
//  - login e confirmação de senha (account): o token segue para o GoTrue em
//    gotrue_meta_security.captcha_token; quem confere é o próprio Supabase Auth
//    (precisa do CAPTCHA ligado no painel com o mesmo provedor).
//  - register: a criação usa a admin API, que ignora CAPTCHA; por isso a função
//    confere o token direto no Turnstile (CAPTCHA_SECRET).
import { ApiError } from './errors.js';

export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const MESSAGE = 'Confirme que você não é um robô e tente de novo.';

/**
 * @typedef {{
 *   enabled: boolean,
 *   tokenFrom: (body: Record<string, unknown>) => string|null,
 *   verify: (token: string|null) => Promise<void>,
 * }} Captcha
 */

/**
 * @param {Record<string, string|undefined>} env
 * @param {typeof fetch} fetchFn
 * @returns {Captcha}
 */
export function createCaptcha(env, fetchFn) {
  const enabled = env.CAPTCHA_ENABLED === 'true';
  const secret = env.CAPTCHA_SECRET ?? '';
  return {
    enabled,
    /** Token do corpo. Desligado: sempre null (nem repassa). Ligado: obrigatório. */
    tokenFrom(body) {
      if (!enabled) return null;
      const t = body.captchaToken;
      if (typeof t !== 'string' || t.length < 1 || t.length > 4096) throw new ApiError('invalid_input', MESSAGE);
      return t;
    },
    /** Confere no Turnstile (usado só onde o GoTrue não confere: register). */
    async verify(token) {
      if (!enabled) return;
      if (!secret) throw new Error('CAPTCHA_ENABLED=true sem CAPTCHA_SECRET');
      if (!token) throw new ApiError('invalid_input', MESSAGE);
      const res = await fetchFn(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        // Sem remoteip de propósito: o IP do usuário não sai daqui.
        body: new URLSearchParams({ secret, response: token }).toString(),
      });
      const json = /** @type {any} */ (await res.json().catch(() => null));
      if (!res.ok || json?.success !== true) throw new ApiError('invalid_input', MESSAGE);
    },
  };
}

export const CAPTCHA_MESSAGE = MESSAGE;
