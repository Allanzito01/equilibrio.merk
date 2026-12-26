import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListItem, ListOp } from '../api-types';
import { isolate } from './ops';

/** Quanto tempo o "Item excluído · Desfazer" fica na tela. */
export const UNDO_MS = 5_000;

export interface UndoToastState {
  /** Muda a cada exclusão (reinicia o aviso). */
  key: number;
  name: string;
  /** O foco vai para o "Desfazer" (a exclusão veio do teclado). */
  focus: boolean;
}

export interface DeleteWithUndo {
  /** Exclui sem confirmar e mostra o aviso com "Desfazer". */
  remove: (item: ListItem, fromKeyboard?: boolean) => void;
  undo: () => void;
  /** O aviso sumiu (tempo ou fechar): no modo `defer`, é aí que a exclusão vai. */
  dismiss: () => void;
  toast: UndoToastState | null;
  /** Itens que a tela esconde enquanto a exclusão espera (modo `defer`). */
  hidden: ReadonlySet<string>;
}

type Mutate = (ops: ListOp[], ok?: string) => boolean;

/**
 * Excluir com "Desfazer".
 * - `restore` (dono): `item.delete` na hora (vai para a lixeira de 30 dias); "Desfazer" manda `item.restore`.
 * - `defer` (link compartilhado, que não tem `item.restore`): o item some da tela e o `item.delete` só é
 *   enviado quando o aviso some (ou a tela fecha); "Desfazer" só mostra o item de novo.
 */
export function useDeleteWithUndo(mode: 'restore' | 'defer', mutate: Mutate, announce: (message: string) => void): DeleteWithUndo {
  const [toast, setToast] = useState<UndoToastState | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const last = useRef<ListItem | null>(null);
  const seq = useRef(0);
  const mutateRef = useRef(mutate);
  const announceRef = useRef(announce);
  useEffect(() => {
    mutateRef.current = mutate;
    announceRef.current = announce;
  });
  // Modo defer: exclusões que ainda não foram enviadas.
  const waiting = useRef(new Map<string, ListItem>());

  const commit = useCallback((item: ListItem) => {
    if (!waiting.current.delete(item.id)) return;
    mutateRef.current([{ op: 'item.delete', id: item.id }], ''); // já foi anunciado ao esconder
    setHidden((prev) => {
      const next = new Set(prev);
      next.delete(item.id);
      return next;
    });
  }, []);

  const remove = useCallback(
    (item: ListItem, fromKeyboard = false) => {
      const previous = last.current;
      if (mode === 'defer') {
        if (previous && previous.id !== item.id) commit(previous); // uma de cada vez: a anterior vai
        waiting.current.set(item.id, item);
        setHidden((prev) => new Set(prev).add(item.id));
        announceRef.current(`"${isolate(item.name)}" excluído.`);
      } else if (!mutateRef.current([{ op: 'item.delete', id: item.id }], `"${isolate(item.name)}" excluído.`)) {
        return;
      }
      last.current = item;
      seq.current += 1;
      setToast({ key: seq.current, name: item.name, focus: fromKeyboard });
    },
    [mode, commit],
  );

  const undo = useCallback(() => {
    const item = last.current;
    last.current = null;
    setToast(null);
    if (!item) return;
    if (mode === 'defer') {
      waiting.current.delete(item.id);
      setHidden((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      announceRef.current(`"${isolate(item.name)}" voltou para a lista.`);
      return;
    }
    mutateRef.current([{ op: 'item.restore', id: item.id }], `"${isolate(item.name)}" voltou para a lista.`);
  }, [mode]);

  const dismiss = useCallback(() => {
    const item = last.current;
    last.current = null;
    setToast(null);
    if (item && mode === 'defer') commit(item);
  }, [mode, commit]);

  // A tela fechou com uma exclusão esperando: ela vai assim mesmo.
  useEffect(
    () => () => {
      for (const item of [...waiting.current.values()]) commit(item);
    },
    [commit],
  );

  return { remove, undo, dismiss, toast, hidden };
}
