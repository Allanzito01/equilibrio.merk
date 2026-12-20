import { useEffect } from 'react';
import type { ListItem } from '../api-types';
import { useListsState, useListsStore } from '../lists/context';
import { SHARED_PATH } from './session';

const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

/** D6: "alterado por <apelido>" / "alterado pelo comprador" (só o dono vê). */
export function shopperMark(item: ListItem): { by: string | null } | null {
  if (!item.shopperMarked) return null;
  return { by: item.shopperNickname ?? null };
}

/** D7: com a tela aberta e o link ativo, o dono busca as mudanças a cada 10 s (sem Realtime). */
export const SHARE_POLL_MS = 10_000;
/** D3: aparelhos por link. */
export const SHARE_MAX_DEVICES = 5;

/**
 * Lê a situação do link ao abrir a lista e, enquanto ele estiver ativo e a aba visível, relê a
 * lista e o link a cada 10 s (as alterações de quem recebeu o link aparecem com a marca).
 */
export function useSharePolling(listId: string, enabled: boolean): void {
  const store = useListsStore();
  const { shares } = useListsState();
  const active = shares[listId]?.status === 'active';

  useEffect(() => {
    if (enabled) void store.loadShare(listId);
  }, [store, listId, enabled]);

  useEffect(() => {
    if (!enabled || !active) return;
    const tick = () => {
      if (document.visibilityState !== 'visible' || offline()) return;
      void store.refresh();
      void store.loadShare(listId);
    };
    const timer = setInterval(tick, SHARE_POLL_MS);
    return () => clearInterval(timer);
  }, [store, listId, enabled, active]);
}

/** Endereço do link: o código vai no fragmento (não chega a servidor, log nem Referer — D2). */
export function shareUrl(code: string, origin: string = window.location.origin): string {
  return `${origin}${SHARED_PATH}#c=${code}`;
}

