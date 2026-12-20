// @ts-check
// share: lista compartilhada pelo link (Parte 4). Quem recebe o link NÃO tem conta
// nem JWT: autentica pela sessão anônima (token de 32 bytes; o banco guarda só o
// sha256). Contrato: docs/plano-parte-4.md e docs/api.md ("Link compartilhado").
//
//  - open  {code, nickname?, accept18: true, acceptTerms: true} => {sessionToken, expiresAt}
//  - read  {sessionToken} => {list, sections, items, expiresAt}
//  - ops   {sessionToken, ops} => {applied}; erro de op => {ok:false, error:{code, message, opIndex}}
//  - leave {sessionToken} => null
//
// O código do link chega aqui (vem do fragmento #c= da URL, que não vai a servidor
// nenhum antes disso) e vira sha256 na hora: nem o código nem o token vão ao banco
// ou ao log. Código inexistente, cancelado ou expirado: a mesma resposta
// (share_expired, "Este link não vale mais.").
import { ApiError } from '../errors.js';
import { requireObject, requireText } from '../validate.js';
import { rateLimit } from '../auth.js';
import { randomToken, sha256Hex } from '../crypto.js';

/** D10: abrir o link, por IP (hash). */
export const SHARE_OPEN_IP_LIMIT = { max: 20, windowSeconds: 600 };
/**
 * read/ops/leave por IP (hash): folga para 5 aparelhos atrás do mesmo IP lendo a
 * cada 10 s (D7) e enviando alterações. O limite principal é por sessão, no banco:
 * 60 lotes e 60 leituras por minuto.
 */
export const SHARE_IP_LIMIT = { max: 600, windowSeconds: 600 };
/** Lote de até 200 ops (Parte 2): o corpo pode passar dos 16 KiB das outras funções. */
export const SHARE_MAX_BODY_BYTES = 128 * 1024;
/**
 * O banco é quem aplica os 30 caracteres (contando caracteres Unicode, não unidades
 * UTF-16: 16 emojis passam). Aqui só um teto de sanidade antes de ir ao banco.
 */
export const SHARE_NICKNAME_MAX = 30;
const NICKNAME_SANITY_MAX = 4 * SHARE_NICKNAME_MAX;
const CODE_MAX = 200;

/**
 * QA-40: o jsonb recusa \u0000 e surrogate solto ANTES da função do banco; o PostgREST
 * responderia 400 fora do envelope (internal 500, sem opIndex), e a fila do comprador
 * trataria isso como "tentar de novo". Aqui a op vira invalid_input com o opIndex.
 */
const BAD_TEXT_RE = /\u0000|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const LONE_SURROGATE_RE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/**
 * Algum texto (valor ou chave, em qualquer profundidade) que o jsonb recusaria?
 * Iterativo: um lote muito aninhado não estoura a pilha.
 * @param {unknown} v
 */
export function hasBadText(v) {
  /** @type {unknown[]} */
  const stack = [v];
  while (stack.length > 0) {
    const x = stack.pop();
    if (typeof x === 'string') {
      if (BAD_TEXT_RE.test(x)) return true;
    } else if (Array.isArray(x)) {
      for (const y of x) stack.push(y);
    } else if (x !== null && typeof x === 'object') {
      for (const [k, y] of Object.entries(x)) {
        if (BAD_TEXT_RE.test(k)) return true;
        stack.push(y);
      }
    }
  }
  return false;
}
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Códigos que o banco pode devolver ao comprador (o resto vira internal). */
const SQL_CODES = new Set([
  'invalid_input', 'forbidden', 'not_found', 'limit_reached', 'rate_limited', 'share_expired', 'share_full',
]);

/** @param {any} r resposta das funções share_* do banco */
function fromSql(r) {
  if (r && r.ok === true) return r;
  const e = r?.error;
  const code = typeof e?.code === 'string' && SQL_CODES.has(e.code) ? /** @type {import('../errors.js').ErrorCode} */ (e.code) : 'internal';
  throw new ApiError(code, code === 'internal' ? undefined : String(e.message), {
    opIndex: typeof e?.opIndex === 'number' ? e.opIndex : null,
  });
}

/**
 * opIndex só no envelope de ops (o mesmo da apply_list_ops): sempre presente, null
 * quando o erro é do lote inteiro. open/read/leave não têm opIndex.
 * @template T @param {boolean} withOpIndex @param {() => Promise<T>} fn
 */
async function envelope(withOpIndex, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ApiError) err.opIndex = withOpIndex ? (err.opIndex ?? null) : undefined;
    throw err;
  }
}

/** Token da sessão: formato errado responde igual a uma sessão morta. @param {unknown} v */
function sessionHash(v) {
  if (typeof v !== 'string' || !TOKEN_RE.test(v)) throw new ApiError('share_expired');
  return sha256Hex(v);
}

/** @param {import('../http.js').Ctx} ctx */
async function ipLimit(ctx) {
  if (!(await rateLimit(ctx, 'share_ip', ctx.ipHash, SHARE_IP_LIMIT.max, SHARE_IP_LIMIT.windowSeconds))) {
    throw new ApiError('rate_limited', 'Muitas solicitações desta conexão. Tente de novo em alguns minutos.');
  }
}

/** @type {import('../http.js').Handler} */
export async function share(body, ctx) {
  const b = requireObject(body);
  return envelope(b.action === 'ops', () => route(b, ctx));
}

/** @param {Record<string, unknown>} b @param {import('../http.js').Ctx} ctx */
async function route(b, ctx) {
  const { backend } = ctx;

  if (b.action === 'open') {
    // Toda tentativa conta, válida ou não (força bruta do código).
    if (!(await rateLimit(ctx, 'share_open_ip', ctx.ipHash, SHARE_OPEN_IP_LIMIT.max, SHARE_OPEN_IP_LIMIT.windowSeconds))) {
      throw new ApiError('rate_limited', 'Muitas tentativas desta conexão. Tente de novo em alguns minutos.');
    }
    if (b.accept18 !== true || b.acceptTerms !== true) {
      throw new ApiError('invalid_input', 'Para continuar, confirme que tem 18 anos ou mais e aceite os Termos de Uso e a Política de Privacidade.');
    }
    // QA-40: o surrogate solto sai do apelido (o \u0000 o cleanText já tira).
    const rawNick = typeof b.nickname === 'string' ? b.nickname.replace(LONE_SURROGATE_RE, '') : b.nickname;
    const nickname = requireText(rawNick, { field: 'apelido', max: NICKNAME_SANITY_MAX, optional: true });
    // Qualquer texto vira hash; formato estranho simplesmente não casa.
    const codeHash = typeof b.code === 'string' && b.code.length <= CODE_MAX ? await sha256Hex(b.code) : null;
    const sessionToken = randomToken(32);
    const r = fromSql(await backend.rpc('share_open', {
      p_code_hash: codeHash, p_session_hash: await sha256Hex(sessionToken), p_nickname: nickname,
    }));
    return { sessionToken, expiresAt: r.expiresAt };
  }

  if (b.action === 'read') {
    const hash = await sessionHash(b.sessionToken);
    await ipLimit(ctx);
    const r = fromSql(await backend.rpc('share_read', { p_session_hash: hash }));
    return { list: r.list, sections: r.sections, items: r.items, expiresAt: r.expiresAt };
  }

  if (b.action === 'ops') {
    const hash = await sessionHash(b.sessionToken);
    await ipLimit(ctx);
    if (!Array.isArray(b.ops)) throw new ApiError('invalid_input', 'Envie as alterações em uma lista "ops".');
    const bad = b.ops.findIndex(hasBadText);
    if (bad >= 0) throw new ApiError('invalid_input', 'Um texto tem um caractere inválido. Apague e digite de novo.', { opIndex: bad });
    const r = fromSql(await backend.rpc('share_ops', { p_session_hash: hash, p_ops: b.ops }));
    return { applied: r.applied };
  }

  if (b.action === 'leave') {
    const hash = await sessionHash(b.sessionToken);
    await ipLimit(ctx);
    fromSql(await backend.rpc('share_leave', { p_session_hash: hash }));
    return null;
  }

  throw new ApiError('invalid_input', 'Ação desconhecida.');
}
