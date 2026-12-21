import { useCallback, useEffect, useRef, useState } from 'react';
import type { ListItem, ListOp, Unit } from '../api-types';
import { useListsStore } from '../lists/context';
import { formatQuantity, parseQuantity, quantityInputProblem } from '../lists/money';
import { cleanName } from '../lists/ops';
import { newId } from '../lists/store';
import { hasVoiceConsent, saveVoiceConsent } from './consent';
import { parseSpeech, planVoiceOps, summarize, VOICE_MAX_ITEMS, type VoiceItem } from './parse';
import { listen, speechErrorText, speechSupported, type Listening } from './speech';

/** D6: por quanto tempo o "Desfazer" fica na tela. */
export const UNDO_MS = 10_000;

export type VoicePhase = 'idle' | 'notice' | 'listening' | 'review';

export interface VoiceRow {
  key: string;
  name: string;
  quantity: string;
  unit: Unit;
  error?: string | null;
}

export interface VoiceUndo {
  text: string;
  ops: ListOp[];
}

export interface VoiceState {
  supported: boolean;
  phase: VoicePhase;
  interim: string;
  message: string;
  rows: VoiceRow[];
  undo: VoiceUndo | null;
  onMic: () => void;
  accept: () => void;
  decline: () => void;
  updateRow: (key: string, patch: Partial<Omit<VoiceRow, 'key'>>) => void;
  removeRow: (key: string) => void;
  cancel: () => void;
  confirm: () => void;
  undoNow: () => void;
}

const LISTENING = 'Ouvindo… fale os itens. Toque no microfone de novo para parar.';

/**
 * Estado da voz numa tela de lista (dono ou quem recebeu o link). O texto falado fica só aqui, na
 * memória da tela, até virar itens (D7).
 */
export function useVoice({ listId, sectionId, items }: { listId: string; sectionId: string | null; items: readonly ListItem[] }): VoiceState {
  const store = useListsStore();
  const [supported] = useState(speechSupported);
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [interim, setInterim] = useState('');
  const [message, setMessage] = useState('');
  const [rows, setRows] = useState<VoiceRow[]>([]);
  const [undo, setUndo] = useState<VoiceUndo | null>(null);
  const listening = useRef<Listening | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(
    () => () => {
      listening.current?.abort();
      clearTimeout(undoTimer.current);
    },
    [],
  );

  const finished = useCallback((finals: string[], error: string | null) => {
    listening.current = null;
    const parsed = finals.length ? parseSpeech(finals.join(', ')) : [];
    if (!parsed.length) {
      setPhase('idle');
      setMessage(error ? speechErrorText(error) : finals.length ? 'Não entendi nenhum item. Tente de novo ou digite.' : 'Não ouvi nada. Toque no microfone e tente de novo, ou digite o item.');
      return;
    }
    const kept = parsed.slice(0, VOICE_MAX_ITEMS);
    setRows(kept.map((item, i) => ({ key: `${i}-${item.name}`, name: item.name, quantity: formatQuantity(item.quantity), unit: item.unit })));
    setPhase('review');
    setMessage(
      `Entendi: ${summarize(kept)}.${parsed.length > kept.length ? ` Só os ${VOICE_MAX_ITEMS} primeiros entram de uma vez.` : ''} Confira e toque em "Adicionar".`,
    );
  }, []);

  const begin = useCallback(() => {
    const session = listen({ onInterim: setInterim, onEnd: finished });
    if (!session) {
      setPhase('idle');
      setMessage('Não consegui ligar o reconhecimento de voz. Digite o item.');
      return;
    }
    listening.current = session;
    setRows([]);
    setPhase('listening');
    setMessage(LISTENING);
  }, [finished]);

  const onMic = useCallback(() => {
    if (listening.current) {
      listening.current.stop();
      return;
    }
    if (!hasVoiceConsent(store.ownerId)) {
      setPhase('notice'); // D3: o aviso vem antes do pedido de permissão do navegador
      setMessage('');
      return;
    }
    begin();
  }, [begin, store]);

  const accept = useCallback(() => {
    saveVoiceConsent(store.ownerId);
    begin();
  }, [begin, store]);

  const decline = useCallback(() => {
    setPhase('idle');
    setMessage('Tudo bem. Você pode digitar os itens.');
  }, []);

  const updateRow = useCallback((key: string, patch: Partial<Omit<VoiceRow, 'key'>>) => {
    setRows((current) => current.map((r) => (r.key === key ? { ...r, ...patch, error: null } : r)));
  }, []);

  const removeRow = useCallback((key: string) => {
    setRows((current) => {
      const next = current.filter((r) => r.key !== key);
      if (!next.length) {
        setPhase('idle');
        setMessage('Nenhum item para adicionar.');
      }
      return next;
    });
  }, []);

  const cancel = useCallback(() => {
    setRows([]);
    setPhase('idle');
    setMessage('Nada foi adicionado.');
  }, []);

  const confirm = useCallback(() => {
    let invalid = false;
    const checked = rows.map((r) => {
      const name = cleanName(r.name);
      const error = !name ? 'Digite o nome do item.' : quantityInputProblem(r.quantity, r.unit);
      if (error) invalid = true;
      return { ...r, error };
    });
    if (invalid) {
      setRows(checked);
      setMessage('Corrija os itens marcados antes de adicionar.');
      return;
    }
    const voiceItems: VoiceItem[] = checked.map((r) => ({ name: cleanName(r.name), quantity: parseQuantity(r.quantity), unit: r.unit }));
    const plan = planVoiceOps(voiceItems, items, listId, sectionId, newId);
    if (!plan.ops.length) {
      cancel();
      return;
    }
    const result = store.mutate(plan.ops);
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    const n = plan.created + plan.summed;
    const text = `${n} ${n === 1 ? 'item adicionado' : 'itens adicionados'}${plan.summed ? ` (${plan.summed === 1 ? '1 somado a um item que já estava na lista' : `${plan.summed} somados a itens que já estavam na lista`})` : ''}.`;
    setRows([]);
    setPhase('idle');
    setMessage('');
    clearTimeout(undoTimer.current);
    setUndo({ text, ops: plan.undo });
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }, [rows, items, listId, sectionId, store, cancel]);

  const undoNow = useCallback(() => {
    if (!undo) return;
    clearTimeout(undoTimer.current);
    const result = store.mutate(undo.ops); // D6: pela fila, funciona sem internet
    setUndo(null);
    setMessage(result.ok ? 'Desfeito: os itens falados saíram da lista.' : result.message);
  }, [undo, store]);

  return { supported, phase, interim, message, rows, undo, onMic, accept, decline, updateRow, removeRow, cancel, confirm, undoNow };
}
