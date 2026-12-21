import { useSyncExternalStore } from 'react';

/**
 * Botão "Instalar app".
 * - Android/Chrome/Edge: o navegador manda `beforeinstallprompt`; guardamos o evento e o botão chama
 *   `prompt()`. Depois de aceito (ou com `appinstalled`), o botão some.
 * - iPhone/iPad (Safari não tem o evento): o botão abre uma ajuda curta (Compartilhar → Tela de Início).
 * - Já instalado (display-mode standalone ou navigator.standalone): nada.
 * O ouvinte é registrado na importação (main.tsx importa cedo), porque o evento pode vir antes da tela.
 */
export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform?: string }>;
}

export type InstallMode = 'none' | 'prompt' | 'ios';

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function onBeforeInstall(event: Event) {
  event.preventDefault(); // nós mostramos o botão; sem a barrinha automática do navegador
  deferred = event as InstallPromptEvent;
  emit();
}

function onInstalled() {
  installed = true;
  deferred = null;
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', onBeforeInstall);
  window.addEventListener('appinstalled', onInstalled);
}

/** O app já está aberto como app instalado. */
export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const media = typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  return media || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone, iPad ou iPod (o iPad novo se apresenta como Mac com toque). */
export function isIos(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

export function installMode(): InstallMode {
  if (installed || isStandalone()) return 'none';
  if (deferred) return 'prompt';
  if (isIos()) return 'ios';
  return 'none';
}

/** Abre o pedido de instalação do navegador. Devolve true se a pessoa aceitou. */
export async function promptInstall(): Promise<boolean> {
  const event = deferred;
  if (!event) return false;
  deferred = null; // o mesmo evento só pode ser usado uma vez
  emit();
  await event.prompt();
  const choice = await event.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
  if (choice.outcome === 'accepted') installed = true;
  emit();
  return choice.outcome === 'accepted';
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useInstallMode(): InstallMode {
  return useSyncExternalStore(subscribe, installMode, () => 'none');
}

/** Só para testes: volta ao estado inicial. */
export function resetInstallForTests() {
  deferred = null;
  installed = false;
  emit();
}
