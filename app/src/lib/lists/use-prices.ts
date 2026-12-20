import { useEffect, useMemo } from 'react';
import type { ListItem } from '../api-types';
import { useListsState, useListsStore } from './context';
import { indexPrices, itemKey, type PriceIndex } from './prices';
import type { PriceCache } from './store';

/** Espera depois de mudar os itens antes de pedir o resumo de novo (digitar vários itens seguidos). */
export const PRICE_REFRESH_DELAY_MS = 400;

export interface ListPrices {
  index: PriceIndex;
  cache: PriceCache | null;
  /** Data dos preços quando vêm do cache guardado (sem atualizar nesta sessão); null se atualizados. */
  staleSince: string | null;
}

/**
 * Resumo de preços da lista (Parte 3): pede ao servidor ao abrir e quando os nomes mudam; sem
 * internet, usa o cache do aparelho. Qualquer falha = sem dados (a tela continua).
 */
export function useListPrices(listId: string, items: readonly ListItem[]): ListPrices {
  const store = useListsStore();
  const { prices, online } = useListsState();
  const keys = useMemo(() => [...new Set(items.map((i) => itemKey(i.name)).filter((k): k is string => k !== null))].sort(), [items]);
  const signature = keys.join('\u0000');

  useEffect(() => {
    if (!online) return;
    const timer = setTimeout(() => void store.loadPrices(listId, signature ? signature.split('\u0000') : []), PRICE_REFRESH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [store, listId, signature, online]);

  const cache = prices[listId] ?? null;
  const index = useMemo(() => indexPrices(cache?.rows ?? []), [cache]);
  return { index, cache, staleSince: cache && !cache.fresh && cache.rows.length ? cache.at : null };
}
