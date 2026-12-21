import type { StoreKeys } from '../lists/store';
import { normalizePath } from '../navigation';

/*
 * Parte 4 — quem recebe o link ("comprador").
 *  - O CÓDIGO vem no fragmento (`/compartilhada#c=<código>`): é lido uma vez, fica só na memória
 *    desta aba e o fragmento sai da barra na hora (history.replaceState). Nunca vai para o
 *    localStorage, log, cache ou servidor de páginas (D2).
 *  - A SESSÃO (sessionToken devolvido pelo `open`) fica no localStorage, numa chave própria,
 *    separada da conta. A fila e o cache da lista do link ficam presos a ela (D9).
 */

export const SHARED_PATH = '/compartilhada';
export const SHARE_SESSION_KEY = 'equilibrio-merk-shared-session';
export const SHOPPER_KEYS: StoreKeys = {
  cache: 'equilibrio-merk-shared-cache',
  queue: 'equilibrio-merk-shared-queue',
  prices: 'equilibrio-merk-shared-prices',
};
/** Apelido (D3): opcional, até 30 caracteres. */
export const NICKNAME_MAX = 30;

const CODE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;

let pendingCode: string | null = null;

/**
 * Lê o código do fragmento `#c=` na rota do link e TIRA o fragmento da barra (mesmo malformado).
 * Chamado antes do primeiro desenho e a cada `hashchange` na tela do link.
 */
export function captureShareCode(loc: Pick<Location, 'pathname' | 'search' | 'hash'> = window.location, hist: Pick<History, 'replaceState' | 'state'> = window.history): void {
  // QA-42: o roteador aceita a barra no fim (`/compartilhada/`); a captura também.
  if (normalizePath(loc.pathname) !== SHARED_PATH || !loc.hash) return;
  const value = new URLSearchParams(loc.hash.slice(1)).get('c');
  hist.replaceState(hist.state, '', `${loc.pathname}${loc.search}`);
  if (value !== null) pendingCode = CODE.test(value) ? value : '';
}

/** O código lido (null = nenhum; '' = veio um código malformado). Fica até ser usado. */
export function peekShareCode(): string | null {
  return pendingCode;
}

export function forgetShareCode(): void {
  pendingCode = null;
}

export interface ShopperSession {
  v: 1;
  token: string;
  expiresAt: string;
  /** Id local (aleatório) que prende o cache e a fila a ESTA sessão. */
  localId: string;
  nickname: string | null;
}

export function loadShopperSession(now: number = Date.now()): ShopperSession | null {
  try {
    const raw = localStorage.getItem(SHARE_SESSION_KEY);
    const s = raw ? (JSON.parse(raw) as Partial<ShopperSession>) : null;
    if (!s || s.v !== 1 || typeof s.token !== 'string' || !TOKEN.test(s.token) || typeof s.expiresAt !== 'string' || typeof s.localId !== 'string') {
      return null;
    }
    if (!(Date.parse(s.expiresAt) > now)) return null; // venceu: a tela trata como link que não vale mais
    return { v: 1, token: s.token, expiresAt: s.expiresAt, localId: s.localId, nickname: typeof s.nickname === 'string' ? s.nickname : null };
  } catch {
    return null;
  }
}

/** Sessão guardada que já venceu (para mostrar "não vale mais" em vez da tela vazia). */
export function hasExpiredShopperSession(now: number = Date.now()): boolean {
  try {
    const raw = localStorage.getItem(SHARE_SESSION_KEY);
    const s = raw ? (JSON.parse(raw) as Partial<ShopperSession>) : null;
    return !!s && typeof s.expiresAt === 'string' && !(Date.parse(s.expiresAt) > now);
  } catch {
    return false;
  }
}

export function saveShopperSession(session: ShopperSession): void {
  try {
    localStorage.setItem(SHARE_SESSION_KEY, JSON.stringify(session));
  } catch {
    /* sem armazenamento: a sessão vale só nesta aba */
  }
}

/** Apaga a sessão, o cache e a fila do link (sair, cancelado, expirado). */
/** Quantas alterações da sessão guardada ainda estão na fila do aparelho (QA-43). */
export function storedShopperQueueLength(): number {
  try {
    const raw = localStorage.getItem(SHOPPER_KEYS.queue);
    const parsed = raw ? (JSON.parse(raw) as { data?: unknown }) : null;
    return Array.isArray(parsed?.data) ? parsed.data.length : 0;
  } catch {
    return 0;
  }
}

export function clearShopperStorage(): void {
  for (const key of [SHARE_SESSION_KEY, SHOPPER_KEYS.cache, SHOPPER_KEYS.queue, SHOPPER_KEYS.prices]) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* nada */
    }
  }
}
