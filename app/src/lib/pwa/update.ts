/*
 * Aviso de atualização do PWA ("Nova versão disponível").
 *
 * Detecção (components/UpdatePrompt.tsx):
 *  - service worker novo esperando (vite-plugin-pwa, registerType 'prompt' → onNeedRefresh);
 *  - rede de segurança: /version.json (gerado no build) mais novo que a versão embutida no JS.
 *    Pega o cliente com JS antigo mesmo se o service worker falhar.
 *  - quando verificar: ao abrir, a cada 30 min, quando a aba volta a ficar visível e ao reconectar.
 *
 * O botão OK (applyUpdate), o equivalente a um Ctrl+F5:
 *  1. se há alterações na fila offline e há internet, envia antes ("Enviando suas alterações…"),
 *     com prazo; o que sobrar continua guardado no aparelho e vai depois;
 *  2. ativa o service worker novo (skipWaiting) e espera ele assumir a página;
 *  3. limpa o Cache Storage do app:
 *     - com SW novo ativo: apaga tudo, menos o precache que ele acabou de montar. Apagar esse
 *       precache deixaria o app sem funcionar offline até a próxima versão;
 *     - sem SW novo (rede de segurança) e com internet: apaga todos os caches e desregistra o
 *       SW, e o reload busca tudo da rede e registra de novo;
 *  4. location.reload().
 * Nunca toca no localStorage nem no IndexedDB (sessão e fila offline sobrevivem).
 */

/** Intervalo das verificações periódicas e do "Depois". */
export const CHECK_INTERVAL_MS = 30 * 60 * 1000;
/** Prazo para enviar a fila antes de recarregar. */
export const SEND_BEFORE_RELOAD_MS = 10_000;
/** Prazo para o SW novo assumir a página depois do skipWaiting. */
export const ACTIVATE_TIMEOUT_MS = 5_000;
export const VERSION_URL = '/version.json';

/** Caches que NUNCA são apagados no OK (reservado para dados do usuário; hoje não há nenhum). */
export const USER_DATA_CACHE_PREFIX = 'equilibrio-merk-data';
/** Precache do Workbox (o do SW recém-ativado). */
const PRECACHE_PREFIX = 'workbox-precache-';

/** Compara "1.10.0" com "1.9.2": >0 se a for mais nova, <0 se mais velha, 0 se igual. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const diff = (x[i] ?? 0) - (y[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

const VERSION_RE = /^\d+\.\d+\.\d+$/;

/** Lê a versão publicada (sem cache do navegador). null se offline ou se a resposta for estranha. */
export async function fetchPublishedVersion(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetchImpl(`${VERSION_URL}?t=${Date.now()}`, { cache: 'no-store', headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown };
    return typeof body.version === 'string' && VERSION_RE.test(body.version) ? body.version : null;
  } catch {
    return null;
  }
}

export type CacheMode = 'keep-precache' | 'all';

/** Apaga os caches do app no Cache Storage. Os de dados do usuário ficam sempre. */
export async function clearAppCaches(mode: CacheMode, cacheStorage: CacheStorage | undefined = globalThis.caches): Promise<string[]> {
  if (!cacheStorage) return [];
  const names = await cacheStorage.keys();
  const doomed = names.filter(
    (name) => !name.startsWith(USER_DATA_CACHE_PREFIX) && !(mode === 'keep-precache' && name.startsWith(PRECACHE_PREFIX)),
  );
  await Promise.all(doomed.map((name) => cacheStorage.delete(name)));
  return doomed;
}

export type UpdateStatus = 'sending' | 'updating';

export interface UpdateDeps {
  pendingChanges: () => number;
  sendPending: (timeoutMs: number) => Promise<number>;
  online: () => boolean;
  /** Ativa o SW novo (se houver um esperando) e espera ele assumir. true = ativou. */
  activateWaiting: () => Promise<boolean>;
  clearCaches: (mode: CacheMode) => Promise<unknown>;
  unregister: () => Promise<unknown>;
  reload: () => void;
  onStatus?: (status: UpdateStatus, pending: number) => void;
}

const safely = async <T>(step: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await step();
  } catch {
    return fallback;
  }
};

/** O que o OK faz. Qualquer passo que falhe não impede o reload. */
export async function applyUpdate(deps: UpdateDeps): Promise<void> {
  const pending = deps.pendingChanges();
  if (pending > 0 && deps.online()) {
    deps.onStatus?.('sending', pending);
    await safely(() => deps.sendPending(SEND_BEFORE_RELOAD_MS), pending);
  }
  deps.onStatus?.('updating', deps.pendingChanges());
  const activated = await safely(deps.activateWaiting, false);
  if (activated) {
    await safely(() => deps.clearCaches('keep-precache'), null);
  } else if (deps.online()) {
    // Rede de segurança: JS antigo sem SW novo à vista → recomeça do zero pela rede.
    await safely(() => deps.clearCaches('all'), null);
    await safely(deps.unregister, null);
  }
  deps.reload();
}

/** Espera o SW novo assumir a página (controllerchange), com prazo. */
export function waitForController(timeoutMs: number = ACTIVATE_TIMEOUT_MS, container: ServiceWorkerContainer | undefined = navigator.serviceWorker): Promise<boolean> {
  return new Promise((resolve) => {
    if (!container) return resolve(false);
    const done = (value: boolean) => {
      clearTimeout(timer);
      container.removeEventListener('controllerchange', onChange);
      resolve(value);
    };
    const onChange = () => done(true);
    const timer = setTimeout(() => done(false), timeoutMs);
    container.addEventListener('controllerchange', onChange);
  });
}
