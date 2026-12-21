// @ts-check
// Adaptador do Supabase só com fetch (sem supabase-js → zero dependências).
// Fala com o GoTrue (/auth/v1) e o PostgREST (/rest/v1) usando a chave de serviço
// (service_role), que existe APENAS no servidor. A chave pode ser a secret key nova
// (sb_secret_…, só no header apikey) ou a JWT legada (apikey + Bearer): keys.js.
import { keyHeaders } from './keys.js';

const PROFILE_COLS =
  'id,username,role,status,must_change_password,disabled_reason,created_at,last_seen_at,terms_version,terms_accepted_at,age_confirmed_at,responsibility_confirmed_at';

/** Erro interno do backend: nunca vai para o cliente (vira "internal"). */
export class BackendError extends Error {}

/**
 * @typedef {{ id: string, username: string, role: 'user'|'admin', status: 'pending'|'active'|'disabled',
 *   must_change_password: boolean, disabled_reason: string|null, created_at: string, last_seen_at: string|null,
 *   terms_version: string|null, terms_accepted_at: string|null, age_confirmed_at: string|null,
 *   responsibility_confirmed_at: string|null }} Profile
 * @typedef {{ access_token: string, refresh_token: string, expires_at: number, user: { id: string } }} Session
 */

/**
 * @param {{ url: string, serviceKey: string, anonKey?: string, fetch?: typeof fetch }} o
 */
export function createBackend(o) {
  const base = o.url.replace(/\/+$/, '');
  const doFetch = o.fetch ?? fetch;
  /** Credencial de serviço (service_role). */
  const service = keyHeaders(o.serviceKey);
  const publicKey = o.anonKey || o.serviceKey;
  /** Credencial pública (anon), para o que um visitante faria: login. */
  const anon = keyHeaders(publicKey);

  /**
   * @param {string} path
   * @param {{ method?: string, body?: unknown, auth?: Record<string, string>, headers?: Record<string, string> }} [opt]
   *   auth: a credencial da chamada, que SUBSTITUI a de serviço (nunca se mistura com
   *   ela: numa configuração mista, o Bearer da service_role não pode vazar para o login).
   */
  async function raw(path, opt = {}) {
    const res = await doFetch(base + path, {
      method: opt.method ?? 'GET',
      headers: { 'Content-Type': 'application/json', ...(opt.auth ?? service), ...(opt.headers ?? {}) },
      body: opt.body === undefined ? undefined : JSON.stringify(opt.body),
    });
    const text = await res.text();
    /** @type {any} */
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json, text };
  }

  /** PostgREST/GoTrue com falha => BackendError (sem eco de dados). */
  async function must(/** @type {string} */ path, /** @type {Parameters<typeof raw>[1]} */ opt) {
    const r = await raw(path, opt);
    if (!r.ok) throw new BackendError(`${opt?.method ?? 'GET'} ${path.split('?')[0]} -> HTTP ${r.status} ${r.json?.code ?? ''}`);
    return r.json;
  }

  const enc = encodeURIComponent;

  return {
    // ---------------- GoTrue ----------------
    /**
     * Password grant. reason: invalid (senha/usuário errados), inactive (hook
     * custom_access_token recusou: senha CERTA, conta não ativa), captcha (o
     * GoTrue recusou o CAPTCHA), rate_limited, error.
     * @param {string} email @param {string} password
     * @param {{ forwardedIp?: string, captchaToken?: string|null, adminBearer?: boolean }} [opt]
     *   forwardedIp: o IP PSEUDÔNIMO (nunca o real — QA-04).
     *   adminBearer: autentica com a service_role (JWT legada no Bearer; secret key
     *   nova só no apikey). Com CAPTCHA ligado, o GoTrue dispensa o CAPTCHA de
     *   chamadas de admin; usado só para CONFIRMAR a senha de quem já está logado (a
     *   sessão + o nosso bloqueio protegem esse caminho).
     * @returns {Promise<{ ok: true, session: Session } | { ok: false, reason: 'invalid'|'inactive'|'captcha'|'rate_limited'|'error' }>}
     */
    async passwordGrant(email, password, opt = {}) {
      const r = await raw('/auth/v1/token?grant_type=password', {
        method: 'POST',
        body: opt.captchaToken
          ? { email, password, gotrue_meta_security: { captcha_token: opt.captchaToken } }
          : { email, password },
        auth: opt.adminBearer ? service : anon,
        headers: opt.forwardedIp ? { 'X-Forwarded-For': opt.forwardedIp } : {},
      });
      if (r.ok && r.json?.access_token && r.json?.user?.id) {
        return {
          ok: true,
          session: {
            access_token: r.json.access_token,
            refresh_token: r.json.refresh_token,
            expires_at: Number(r.json.expires_at),
            user: { id: r.json.user.id },
          },
        };
      }
      if (r.text.includes('account_not_active')) return { ok: false, reason: 'inactive' };
      if (r.json?.error_code === 'captcha_failed' || /captcha/i.test(String(r.json?.msg ?? ''))) {
        return { ok: false, reason: 'captcha' };
      }
      if (r.status === 429) return { ok: false, reason: 'rate_limited' };
      if (r.status === 400) return { ok: false, reason: 'invalid' };
      return { ok: false, reason: 'error' };
    },

    /** Usuário de um access token (o GoTrue confere assinatura, validade e sessão). @param {string} token */
    async getUser(token) {
      // apikey = a chave pública; Bearer = o JWT do USUÁRIO (nunca uma chave de API).
      const r = await raw('/auth/v1/user', { auth: { apikey: publicKey, Authorization: `Bearer ${token}` } });
      if (r.ok && typeof r.json?.id === 'string') return { id: /** @type {string} */ (r.json.id) };
      if (r.status === 401 || r.status === 403 || r.status === 404) return null;
      throw new BackendError(`GET /auth/v1/user -> HTTP ${r.status}`);
    },

    /**
     * @param {string} email @param {string} password
     * @returns {Promise<{ ok: true, id: string } | { ok: false, reason: 'exists'|'weak'|'error' }>}
     */
    async adminCreateUser(email, password) {
      const r = await raw('/auth/v1/admin/users', { method: 'POST', body: { email, password, email_confirm: true } });
      const id = r.json?.id ?? r.json?.user?.id;
      if (r.ok && typeof id === 'string') return { ok: true, id };
      const code = String(r.json?.error_code ?? r.json?.code ?? '');
      const msg = String(r.json?.msg ?? r.json?.message ?? '');
      if (code === 'email_exists' || code === 'user_already_exists' || /already been registered/i.test(msg)) {
        return { ok: false, reason: 'exists' };
      }
      if (code === 'weak_password') return { ok: false, reason: 'weak' };
      return { ok: false, reason: 'error' };
    },

    /** @param {string} id @param {string} password */
    async adminUpdatePassword(id, password) {
      await must(`/auth/v1/admin/users/${enc(id)}`, { method: 'PUT', body: { password } });
    },

    /** Exclusão definitiva (não "soft delete"). @param {string} id */
    async adminDeleteUser(id) {
      await must(`/auth/v1/admin/users/${enc(id)}`, { method: 'DELETE', body: { should_soft_delete: false } });
    },

    // ---------------- PostgREST ----------------
    /** @param {string} username @returns {Promise<Profile|null>} */
    async profileByUsername(username) {
      const rows = await must(`/rest/v1/profiles?select=${PROFILE_COLS}&username=eq.${enc(username)}`);
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },

    /** @param {string} id @returns {Promise<Profile|null>} */
    async profileById(id) {
      const rows = await must(`/rest/v1/profiles?select=${PROFILE_COLS}&id=eq.${enc(id)}`);
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    },

    /** @returns {Promise<Profile[]>} */
    async listProfiles() {
      return must(`/rest/v1/profiles?select=${PROFILE_COLS}&order=created_at.desc&limit=1000`);
    },

    /** @param {string} id @param {Record<string, unknown>} patch */
    async updateProfile(id, patch) {
      const rows = await must(`/rest/v1/profiles?id=eq.${enc(id)}&select=id`, {
        method: 'PATCH',
        body: patch,
        headers: { Prefer: 'return=representation' },
      });
      return Array.isArray(rows) ? rows.length : 0;
    },

    /** @param {{ event: string, actor_id?: string|null, target_id?: string|null, ip_hash?: string|null }} row */
    async insertAudit(row) {
      await must('/rest/v1/audit_log', { method: 'POST', body: row, headers: { Prefer: 'return=minimal' } });
    },

    /** @param {string} targetId */
    async auditForTarget(targetId) {
      return must(`/rest/v1/audit_log?select=event,created_at&target_id=eq.${enc(targetId)}&order=created_at.desc&limit=1000`);
    },

    /** @param {{ sender_id: string|null, nickname: string|null, message: string, ip_hash: string|null }} row */
    async insertMessage(row) {
      await must('/rest/v1/admin_messages', { method: 'POST', body: row, headers: { Prefer: 'return=minimal' } });
    },

    /** @param {string} senderId */
    async listMessagesBySender(senderId) {
      return must(
        `/rest/v1/admin_messages?select=id,nickname,message,status,reply,replied_at,created_at&sender_id=eq.${enc(senderId)}&order=created_at.desc&limit=200`,
      );
    },

    /** @param {string} id @param {Record<string, unknown>} patch @returns {Promise<number>} linhas alteradas */
    async updateMessage(id, patch) {
      const rows = await must(`/rest/v1/admin_messages?id=eq.${enc(id)}&select=id`, {
        method: 'PATCH',
        body: patch,
        headers: { Prefer: 'return=representation' },
      });
      return Array.isArray(rows) ? rows.length : 0;
    },

    /** Chama função SQL (só as liberadas para service_role). @param {string} fn @param {Record<string, unknown>} args */
    async rpc(fn, args) {
      return must(`/rest/v1/rpc/${enc(fn)}`, { method: 'POST', body: args });
    },
  };
}

/** @typedef {ReturnType<typeof createBackend>} Backend */
