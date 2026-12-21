#!/usr/bin/env node
// @ts-check
/**
 * create-admin — cria (ou recupera) a conta de ADMINISTRADOR do equilibrio.merk.
 *
 * É o ÚNICO jeito de criar um admin (nunca pelo "Registre-se") e o único jeito
 * de recuperar a senha do admin. Sem dependências: usa só Node ≥ 18 (fetch).
 *
 * Uso (na raiz do repositório):
 *   node scripts/create-admin.mjs --username <nome>                    cria, ou só garante admin/active
 *   node scripts/create-admin.mjs --username <nome> --reset-password   troca a senha e derruba as sessões
 *   node scripts/create-admin.mjs --username <nome> --promote-existing promove um usuário comum já existente
 *   opções: --env <arquivo> (padrão: .env na raiz)  --help
 *
 * Lê SUPABASE_URL e a chave de serviço do .env local (nunca commitado) ou do
 * ambiente: EQ_SERVICE_KEY (a secret key nova, sb_secret_…) ou, na falta,
 * SUPABASE_SERVICE_ROLE_KEY (JWT legada). A chave nova vai só no header apikey
 * (supabase/functions/_shared/keys.js). A senha é pedida no terminal (sem eco, duas vezes) ou vem de
 * ADMIN_PASSWORD no AMBIENTE (nunca do .env). Senha e chave nunca são impressas.
 *
 * Idempotente: rodar de novo não duplica nada; só corrige role/status.
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { keyHeaders, resolveKeys } from '../supabase/functions/_shared/keys.js';

export const EMAIL_DOMAIN = 'users.equilibrio-merk.invalid';
export const USERNAME_RE = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
export const ADMIN_MIN_PASSWORD = 14;
/** bcrypt (GoTrue) ignora o que passa de 72 bytes. */
export const MAX_PASSWORD_BYTES = 72;

const HELP = `Uso: node scripts/create-admin.mjs --username <nome> [--reset-password] [--promote-existing] [--env <arquivo>]

  --username <nome>     3 a 30 caracteres: a-z 0-9 . _ - (sem ponto no início/fim ou "..")
  --reset-password      troca a senha de um admin existente e encerra todas as sessões dele
  --promote-existing    permite promover a admin um usuário comum que já existe
  --env <arquivo>       arquivo com SUPABASE_URL e EQ_SERVICE_KEY (ou SUPABASE_SERVICE_ROLE_KEY) (padrão: .env)

A senha (mínimo ${ADMIN_MIN_PASSWORD} caracteres) é pedida no terminal, sem eco.
Para uso não interativo, defina ADMIN_PASSWORD no ambiente (nunca no .env).`;

/** Erro seguro para exibir (sem segredos). */
export class AdminScriptError extends Error {}

/**
 * Parser mínimo de .env (KEY=VALUE, comentários com #, aspas opcionais).
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseEnv(text) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    out[m[1]] = value;
  }
  return out;
}

/**
 * @param {string[]} argv
 * @returns {{ username?: string, resetPassword: boolean, promoteExisting: boolean, envFile?: string, help: boolean }}
 */
export function parseArgs(argv) {
  const args = { username: undefined, resetPassword: false, promoteExisting: false, envFile: undefined, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--reset-password') args.resetPassword = true;
    else if (a === '--promote-existing') args.promoteExisting = true;
    else if (a === '--username' || a === '--env') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new AdminScriptError(`Faltou o valor de ${a}.`);
      if (a === '--username') args.username = v;
      else args.envFile = v;
    } else if (a.startsWith('--username=')) args.username = a.slice('--username='.length);
    else if (a.startsWith('--env=')) args.envFile = a.slice('--env='.length);
    else throw new AdminScriptError(`Opção desconhecida: ${a}`);
  }
  return args;
}

/** @param {string|undefined} username @returns {string} normalizado */
export function validateUsername(username) {
  const u = (username ?? '').trim().toLowerCase();
  if (u.length < 3 || u.length > 30 || !USERNAME_RE.test(u)) {
    throw new AdminScriptError(
      'Username inválido: use 3 a 30 caracteres a-z, 0-9, ponto, _ ou - (sem ponto no início/fim nem "..").',
    );
  }
  return u;
}

/** @param {string} password @param {string} username */
export function validateAdminPassword(password, username) {
  if (typeof password !== 'string' || password.length < ADMIN_MIN_PASSWORD) {
    throw new AdminScriptError(`A senha do admin precisa de pelo menos ${ADMIN_MIN_PASSWORD} caracteres.`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AdminScriptError(`A senha pode ter no máximo ${MAX_PASSWORD_BYTES} bytes.`);
  }
  if (password.trim() !== password) {
    throw new AdminScriptError('A senha não pode começar nem terminar com espaço.');
  }
  if (new Set(password).size < 6) {
    throw new AdminScriptError('A senha é repetitiva demais: use mais caracteres diferentes.');
  }
  if (password.toLowerCase().includes(username.toLowerCase())) {
    throw new AdminScriptError('A senha não pode conter o username.');
  }
}

/** @param {string|undefined} url @returns {string} sem barra final */
export function validateSupabaseUrl(url) {
  let parsed;
  try {
    parsed = new URL(url ?? '');
  } catch {
    throw new AdminScriptError('SUPABASE_URL ausente ou inválida.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
    throw new AdminScriptError('SUPABASE_URL precisa usar https:// (http só para localhost).');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

/**
 * Lê configuração: ambiente sobrepõe o arquivo .env.
 * @param {{ envFile?: string, cwd: string, env: NodeJS.ProcessEnv }} o
 */
export function loadConfig({ envFile, cwd, env }) {
  const file = resolve(cwd, envFile ?? '.env');
  const fromFile = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
  const supabaseUrl = validateSupabaseUrl(env.SUPABASE_URL || fromFile.SUPABASE_URL);
  // Para cada nome, o ambiente sobrepõe o arquivo; entre os nomes, EQ_SERVICE_KEY vence.
  const { serviceKey } = resolveKeys({ ...fromFile, ...env });
  if (!serviceKey) {
    throw new AdminScriptError(`EQ_SERVICE_KEY (ou SUPABASE_SERVICE_ROLE_KEY) não encontrada (procurei no ambiente e em ${file}).`);
  }
  return { supabaseUrl, serviceKey };
}

/**
 * Lógica principal (injetável para testes).
 * @param {{
 *   supabaseUrl: string, serviceKey: string, username: string,
 *   resetPassword?: boolean, promoteExisting?: boolean,
 *   getPassword: () => Promise<string>,
 *   fetch?: typeof fetch,
 *   log?: (msg: string) => void,
 * }} o
 * @returns {Promise<{ action: 'created'|'unchanged'|'updated'|'password_reset', userId: string }>}
 */
export async function createAdmin(o) {
  const doFetch = o.fetch ?? fetch;
  const log = o.log ?? ((m) => console.log(m));
  const base = validateSupabaseUrl(o.supabaseUrl);
  const username = validateUsername(o.username);
  const headers = { ...keyHeaders(o.serviceKey), 'Content-Type': 'application/json' };

  /** @param {string} path @param {{ method?: string, body?: unknown, prefer?: string }} [opt] */
  async function call(path, opt = {}) {
    const res = await doFetch(base + path, {
      method: opt.method ?? 'GET',
      headers: opt.prefer ? { ...headers, Prefer: opt.prefer } : headers,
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
    if (!res.ok) {
      const detail = json && (json.msg || json.message || json.error_description || json.error || json.code);
      throw new AdminScriptError(
        `Falha em ${opt.method ?? 'GET'} ${path.split('?')[0]} (HTTP ${res.status})${detail ? `: ${String(detail).slice(0, 200)}` : ''}`,
      );
    }
    return json;
  }

  /** @param {string} event @param {string} targetId */
  const audit = (event, targetId) =>
    call('/rest/v1/audit_log', { method: 'POST', body: { event, target_id: targetId }, prefer: 'return=minimal' });

  async function askPassword() {
    const pw = await o.getPassword();
    validateAdminPassword(pw, username);
    return pw;
  }

  const found = await call(
    `/rest/v1/profiles?select=id,role,status,disabled_reason,must_change_password&username=eq.${encodeURIComponent(username)}`,
  );
  const profile = Array.isArray(found) ? found[0] : undefined;

  if (!profile) {
    const password = await askPassword();
    const created = await call('/auth/v1/admin/users', {
      method: 'POST',
      body: { email: `${username}@${EMAIL_DOMAIN}`, password, email_confirm: true },
    });
    const userId = created?.id ?? created?.user?.id;
    if (!userId) throw new AdminScriptError('O Supabase não devolveu o id do usuário criado.');
    await call(`/rest/v1/profiles?id=eq.${userId}`, {
      method: 'PATCH',
      body: { role: 'admin', status: 'active', disabled_reason: null, must_change_password: false },
      prefer: 'return=minimal',
    });
    await audit('register', userId);
    await audit('activate', userId);
    log(`Admin "${username}" criado e ativo.`);
    return { action: 'created', userId };
  }

  if (profile.role !== 'admin' && !o.promoteExisting) {
    throw new AdminScriptError(
      `"${username}" já existe como usuário comum. Para promovê-lo a admin, rode de novo com --promote-existing.`,
    );
  }

  let action = /** @type {'unchanged'|'updated'|'password_reset'} */ ('unchanged');

  if (o.resetPassword) {
    const password = await askPassword();
    await call(`/auth/v1/admin/users/${profile.id}`, { method: 'PUT', body: { password } });
    const revoked = await call('/rest/v1/rpc/admin_revoke_sessions', {
      method: 'POST',
      body: { p_user_id: profile.id },
    });
    await audit('password_change', profile.id);
    log(`Senha do admin "${username}" trocada; ${Number(revoked) || 0} sessão(ões) encerrada(s).`);
    action = 'password_reset';
  }

  const needsFix =
    profile.role !== 'admin' ||
    profile.status !== 'active' ||
    profile.disabled_reason !== null ||
    profile.must_change_password !== false;
  if (needsFix) {
    await call(`/rest/v1/profiles?id=eq.${profile.id}`, {
      method: 'PATCH',
      body: { role: 'admin', status: 'active', disabled_reason: null, must_change_password: false },
      prefer: 'return=minimal',
    });
    if (profile.status !== 'active') await audit('activate', profile.id);
    log(`Admin "${username}" garantido como admin ativo.`);
    if (action === 'unchanged') action = 'updated';
  } else if (action === 'unchanged') {
    log(`Admin "${username}" já existe e está ativo. Nada mudou (use --reset-password para trocar a senha).`);
  }

  return { action, userId: profile.id };
}

/**
 * Lê uma linha sem eco no terminal.
 * @param {string} question
 * @returns {Promise<string>}
 */
function promptHidden(question) {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    return Promise.reject(
      new AdminScriptError('Sem terminal interativo: defina ADMIN_PASSWORD no ambiente para rodar sem prompt.'),
    );
  }
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolvePw, reject) => {
    let buf = '';
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off('data', onData);
      stdout.write('\n');
    };
    /** @param {string} chunk */
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          finish();
          resolvePw(buf);
          return;
        }
        if (c === '\u0003') {
          finish();
          reject(new AdminScriptError('Cancelado.'));
          return;
        }
        if (c === '\u007f' || c === '\b') buf = buf.slice(0, -1);
        else buf += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function interactivePassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const first = await promptHidden(`Nova senha do admin (mínimo ${ADMIN_MIN_PASSWORD} caracteres): `);
  const second = await promptHidden('Repita a senha: ');
  if (first !== second) throw new AdminScriptError('As senhas não conferem.');
  return first;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help || !args.username) {
      console.log(HELP);
      process.exitCode = args.help ? 0 : 1;
      return;
    }
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const { supabaseUrl, serviceKey } = loadConfig({ envFile: args.envFile, cwd: repoRoot, env: process.env });
    await createAdmin({
      supabaseUrl,
      serviceKey,
      username: args.username,
      resetPassword: args.resetPassword,
      promoteExisting: args.promoteExisting,
      getPassword: interactivePassword,
    });
  } catch (err) {
    // Só mensagens próprias são exibidas por inteiro; o resto vira genérico.
    const code = /** @type {any} */ (err)?.cause?.code;
    console.error(
      err instanceof AdminScriptError
        ? `Erro: ${err.message}`
        : `Erro inesperado${code ? ` (${code})` : ''}: verifique SUPABASE_URL e a conexão. Detalhes omitidos por segurança.`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
