import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { pendingChanges, sendAllPending } from '../lib/pwa/pending';
import {
  applyUpdate,
  CHECK_INTERVAL_MS,
  clearAppCaches,
  compareVersions,
  fetchPublishedVersion,
  waitForController,
  type UpdateStatus,
} from '../lib/pwa/update';
import { UpdateContext, type CheckResult, type UpdateControls } from '../lib/pwa/update-context';
import { APP_VERSION } from '../lib/version';
import { UpdateDialog } from './UpdateDialog';

/** Evita checar duas vezes seguidas (pageshow e visibilitychange chegam juntos ao abrir). */
const MIN_GAP_MS = 10_000;

interface Probe {
  published: string | null;
  newer: boolean;
  result: CheckResult;
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

/**
 * Atualização do PWA com aviso (registerType 'prompt'). Monta uma vez na raiz (main.tsx).
 *  - Abre "Nova versão disponível" quando há SW novo esperando ou /version.json mais novo.
 *  - Checa ao abrir, a cada 30 min, quando a aba volta a ficar visível (o app instalado fica
 *    suspenso, não fechado), no pageshow e ao reconectar.
 *  - "Depois": o aviso some e volta depois de 30 min ou na próxima abertura do app (a escolha
 *    não é guardada no aparelho). Ao fechar todas as abas, o SW novo assume sozinho.
 */
export function UpdateProvider({ children, reload = () => window.location.reload() }: { children: ReactNode; reload?: () => void }) {
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const applying = useRef(false);
  const lastCheck = useRef(0);
  const [latest, setLatest] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [snoozed, setSnoozed] = useState(false);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [pending, setPending] = useState(0);
  /** De onde veio a atualização em andamento: do aviso (mostra o progresso nele) ou dos botões. */
  const [source, setSource] = useState<'dialog' | 'tools' | null>(null);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, reg) {
      registration.current = reg ?? null;
    },
    // O SW novo assumiu a página. Durante o OK quem recarrega é o applyUpdate (depois de limpar
    // os caches); se foi outra aba que atualizou, recarrega já, como o padrão do plugin.
    onNeedReload() {
      if (!applying.current) reload();
    },
  });

  /** Procura SW novo e lê /version.json. Não mexe em estado (quem chama aplica com `settle`). */
  const probe = useCallback(async (force = false): Promise<Probe | null> => {
    const now = Date.now();
    if (!force && now - lastCheck.current < MIN_GAP_MS) return null;
    lastCheck.current = now;
    const reg = registration.current;
    if (reg && online() && !reg.installing) await reg.update().catch(() => undefined);
    const published = await fetchPublishedVersion();
    const newer = published !== null && compareVersions(published, APP_VERSION) > 0;
    const result: CheckResult = newer || reg?.waiting ? 'update' : published ? 'current' : 'unknown';
    return { published, newer, result };
  }, []);

  const settle = useCallback((probed: Probe | null): CheckResult => {
    if (!probed) return 'unknown';
    if (probed.published) setLatest(probed.published);
    if (probed.result === 'update') setStale(true); // versão nova publicada ou SW novo esperando
    return probed.result;
  }, []);

  // Checagens: ao abrir, a cada 30 min, ao voltar a ficar visível, no pageshow e ao reconectar.
  useEffect(() => {
    const check = (force: boolean) => void probe(force).then(settle);
    check(true);
    const timer = setInterval(() => check(true), CHECK_INTERVAL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check(false);
    };
    const onShow = () => check(false);
    const onOnline = () => check(true);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('online', onOnline);
    };
  }, [probe, settle]);

  // SW novo esperando: confere a versão publicada para mostrar "versão X.Y.Z" no aviso.
  useEffect(() => {
    if (needRefresh) void probe(true).then(settle);
  }, [needRefresh, probe, settle]);

  // "Depois" vale 30 min (ou até a próxima abertura do app: não é guardado no aparelho).
  useEffect(() => {
    if (!snoozed) return;
    const timer = setTimeout(() => setSnoozed(false), CHECK_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [snoozed]);

  const run = useCallback(async (from: 'dialog' | 'tools') => {
    if (applying.current) return;
    applying.current = true;
    setSource(from);
    await applyUpdate({
      pendingChanges,
      sendPending: sendAllPending,
      online,
      activateWaiting: async () => {
        const reg = registration.current ?? (await navigator.serviceWorker?.getRegistration()) ?? null;
        if (!reg?.waiting) return false;
        const taken = waitForController();
        await updateServiceWorker(true); // skipWaiting do SW novo (vite-plugin-pwa)
        reg.waiting?.postMessage({ type: 'SKIP_WAITING' }); // reforço, caso o plugin ainda não o conheça
        return taken;
      },
      clearCaches: (mode) => clearAppCaches(mode),
      unregister: async () => {
        const regs = (await navigator.serviceWorker?.getRegistrations()) ?? [];
        await Promise.all(regs.map((r) => r.unregister()));
      },
      reload,
      onStatus: (next, count) => {
        setStatus(next);
        setPending(count);
      },
    });
  }, [updateServiceWorker, reload]);

  const controls = useMemo<UpdateControls>(
    () => ({
      checkNow: async () => {
        const result = settle(await probe(true));
        if (result === 'update') setSnoozed(false); // pedido explícito: mostra mesmo após "Depois"
        return result;
      },
      reloadApp: () => run('tools'),
    }),
    [probe, settle, run],
  );

  const newer = latest && compareVersions(latest, APP_VERSION) > 0 ? latest : null;
  const open = source === 'dialog' || (source === null && (needRefresh || stale) && !snoozed);

  return (
    <UpdateContext.Provider value={controls}>
      {children}
      {open && (
        <UpdateDialog
          version={newer}
          status={status}
          pending={pending}
          onUpdate={() => void run('dialog')}
          onLater={() => setSnoozed(true)}
        />
      )}
    </UpdateContext.Provider>
  );
}
