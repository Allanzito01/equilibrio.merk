import { useSyncExternalStore } from 'react';

/** "Agrupar automaticamente": ligado por padrão, guardado neste aparelho (não é dado pessoal). */
export const AUTO_GROUP_KEY = 'equilibrio-merk-agrupar';

const listeners = new Set<() => void>();

export function autoGroupEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_GROUP_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAutoGroup(on: boolean): void {
  try {
    if (on) localStorage.removeItem(AUTO_GROUP_KEY);
    else localStorage.setItem(AUTO_GROUP_KEY, 'off');
  } catch {
    /* sem armazenamento: vale só nesta tela */
  }
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === AUTO_GROUP_KEY || e.key === null) fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
};

export function useAutoGroup(): boolean {
  return useSyncExternalStore(subscribe, autoGroupEnabled, () => true);
}
