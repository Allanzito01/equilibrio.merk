import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ListItem, ListOp, Unit } from '../api-types';
import type { Placement } from '../categories/group';
import { useListsStore } from '../lists/context';
import { formatQuantity, parseQuantity, quantityInputProblem } from '../lists/money';
import { cleanName, ITEM_NAME_MAX } from '../lists/ops';
import { newId } from '../lists/store';
import { hasVoiceConsent, saveVoiceConsent } from './consent';
import { parseSpeech, planVoiceOps, resolveVoiceUndo, summarize, VOICE_MAX_ITEMS, type VoiceItem, type VoicePlan } from './parse';
import { listen, speechErrorText, speechSupported, type Listening } from './speech';

/** D6: por quanto tempo o "Desfazer" fica na tela. */
export const UNDO_MS = 10_000;

export type VoicePhase = 'idle' | 'notice' | 'listening' | 'review';

export interface VoiceRow {
  key: string;
  name: string;
  quantity: string;
  unit: Unit;
  /** QA-51: erro de cada campo, no campo certo. */
  nameError?: string | null;
  quantityError?: string | null;
}

export interface VoiceUndo {
  text: string;
  plan: Pick<VoicePlan, 'createdIds' | 'added'>;
  /** Sublistas criadas pelo grupo automático (saem no Desfazer se ficarem vazias). */
  createdSections?: string[];
}

/** QA-48: linha sem nome (pedaço só com quantidade) vem marcada. */
export const NO_NAME = 'Diga ou digite o nome do item.';
export const NAME_TOO_LONG = `O nome pode ter até ${ITEM_NAME_MAX} caracteres.`;

export interface VoiceState {
  supported: boolean;
  phase: VoicePhase;
  interim: string;
  message: string;
  rows: VoiceRow[];
  undo: VoiceUndo | null;
  /** QA-50: ref (de callback) do botão do microfone, que recebe o foco quando o painel fecha. */
  bindMic: (el: HTMLButtonElement | null) => void;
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
export function useVoice({
  listId,
  sectionId,
  items,
  fieldRef,
  groupOps,
  onGrouped,
}: {
  listId: string;
  sectionId: string | null;
  items: readonly ListItem[];
  /** Sem suporte de voz, o foco volta a este campo ("Adicionar item"). */
  fieldRef?: RefObject<HTMLInputElement>;
  /** Grupos automáticos (só sem sublista escolhida): põe cada item na sublista do grupo. */
  groupOps?: (ops: ListOp[]) => { ops: ListOp[]; placed: Placement[] };
  onGrouped?: (placed: Placement[]) => void;
}): VoiceState {
  const store = useListsStore();
  const [supported] = useState(speechSupported);
  const [phase, setPhase] = useState<VoicePhase>('idle');
  const [interim, setInterim] = useState('');
  const [message, setMessage] = useState('');
  const [rows, setRows] = useState<VoiceRow[]>([]);
  const [undo, setUndo] = useState<VoiceUndo | null>(null);
  const listening = useRef<Listening | null>(null);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const micRef = useRef<HTMLButtonElement | null>(null);
  const bindMic = useCallback((el: HTMLButtonElement | null) => {
    micRef.current = el;
  }, []);
  // QA-50: quando o aviso, o resumo ou o "Desfazer" somem, o foco volta ao microfone (ou ao campo).
  const [focusTick, setFocusTick] = useState(0);
  const focusBack = useCallback(() => setFocusTick((n) => n + 1), []);
  useEffect(() => {
    if (!focusTick) return;
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return; // não rouba o foco de quem está em outro lugar
    (micRef.current ?? fieldRef?.current)?.focus();
  }, [focusTick, fieldRef]);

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
    setRows(
      kept.map((item, i) => ({
        key: `${i}-${item.name}`,
        name: item.name,
        quantity: formatQuantity(item.quantity),
        unit: item.unit,
        nameError: item.name ? null : NO_NAME,
      })),
    );
    setPhase('review');
    const unnamed = kept.some((i) => !i.name);
    setMessage(
      `Entendi: ${summarize(kept)}.${parsed.length > kept.length ? ` Só os ${VOICE_MAX_ITEMS} primeiros entram de uma vez.` : ''}${unnamed ? ' Falta o nome de um item.' : ''} Confira e toque em "Adicionar".`,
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
    focusBack(); // QA-50: o aviso some; o foco vai ao microfone ("Parar de ouvir")
  }, [begin, store, focusBack]);

  const decline = useCallback(() => {
    setPhase('idle');
    setMessage('Tudo bem. Você pode digitar os itens.');
    focusBack();
  }, [focusBack]);

  const updateRow = useCallback((key: string, patch: Partial<Omit<VoiceRow, 'key'>>) => {
    setRows((current) =>
      current.map((r) =>
        r.key === key
          ? {
              ...r,
              ...patch,
              nameError: 'name' in patch ? null : r.nameError,
              quantityError: 'quantity' in patch || 'unit' in patch ? null : r.quantityError,
            }
          : r,
      ),
    );
  }, []);

  const removeRow = useCallback((key: string) => {
    setRows((current) => {
      const next = current.filter((r) => r.key !== key);
      if (!next.length) {
        setPhase('idle');
        setMessage('Nenhum item para adicionar.');
        focusBack();
      }
      return next;
    });
  }, [focusBack]);

  const cancel = useCallback(() => {
    setRows([]);
    setPhase('idle');
    setMessage('Nada foi adicionado.');
    focusBack();
  }, [focusBack]);

  const confirm = useCallback(() => {
    let invalid = false;
    const checked = rows.map((r) => {
      const name = cleanName(r.name);
      const nameError = !name ? NO_NAME : Array.from(name).length > ITEM_NAME_MAX ? NAME_TOO_LONG : null;
      const quantityError = quantityInputProblem(r.quantity, r.unit);
      if (nameError || quantityError) invalid = true;
      return { ...r, nameError, quantityError };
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
    const grouped = sectionId === null && groupOps ? groupOps(plan.ops) : { ops: plan.ops, placed: [] };
    let result = store.mutate(grouped.ops);
    let placed = grouped.placed;
    if (!result.ok && placed.length) {
      result = store.mutate(plan.ops); // ex.: limite de sublistas — adiciona sem agrupar
      placed = [];
    }
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    onGrouped?.(placed);
    const createdSections = [...new Set(placed.filter((p) => p.created).map((p) => p.sectionId))];
    const n = plan.created + plan.summed;
    const text = `${n} ${n === 1 ? 'item adicionado' : 'itens adicionados'}${plan.summed ? ` (${plan.summed === 1 ? '1 somado a um item que já estava na lista' : `${plan.summed} somados a itens que já estavam na lista`})` : ''}.`;
    setRows([]);
    setPhase('idle');
    setMessage('');
    clearTimeout(undoTimer.current);
    setUndo({ text, plan: { createdIds: plan.createdIds, added: plan.added }, createdSections });
    undoTimer.current = setTimeout(() => {
      // QA-57: só devolve o foco se ele estava no próprio "Desfazer"
      const onUndo = document.activeElement instanceof Element && document.activeElement.closest('.voice-undo') !== null;
      setUndo(null);
      if (onUndo) focusBack();
    }, UNDO_MS);
    focusBack();
  }, [rows, items, listId, sectionId, store, cancel, focusBack, groupOps, onGrouped]);

  const undoNow = useCallback(() => {
    if (!undo) return;
    clearTimeout(undoTimer.current);
    // QA-49: subtrai da quantidade ATUAL o que a voz somou; D6: pela fila, funciona sem internet
    const resolved = resolveVoiceUndo(undo.plan, items);
    const { changed } = resolved;
    const ops = [...resolved.ops];
    // sublista que o grupo automático criou para estes itens e ficou vazia sai junto
    for (const sid of undo.createdSections ?? []) {
      const others = items.some((i) => i.sectionId === sid && !i.deletedAt && !undo.plan.createdIds.includes(i.id));
      if (!others) ops.push({ op: 'section.delete', id: sid });
    }
    const result = ops.length ? store.mutate(ops) : { ok: true as const };
    setUndo(null);
    focusBack();
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    const warn = changed.map((name) => `O ${name} foi alterado depois; confira a quantidade.`).join(' ');
    setMessage(warn ? `Desfeito. ${warn}` : 'Desfeito: os itens falados saíram da lista.');
  }, [undo, items, store, focusBack]);

  return { supported, phase, interim, message, rows, undo, bindMic, onMic, accept, decline, updateRow, removeRow, cancel, confirm, undoNow };
}
