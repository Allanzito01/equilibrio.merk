/*
 * Parte 5 (D1/D7/D8): reconhecimento de fala DO NAVEGADOR (Web Speech API). O app não grava nem
 * recebe áudio: nada de MediaRecorder nem getUserMedia próprio. O texto reconhecido fica só na
 * memória da tela até virar itens; nunca vai para log, armazenamento ou terceiros nossos.
 */

/** O pedaço da Web Speech API que usamos (o navegador pode ter mais). */
export interface RecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: { readonly transcript: string };
}
export interface RecognitionEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResultLike };
}
export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

function ctor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** O navegador reconhece fala? (Firefox: não — a tela manda digitar.) */
export function speechSupported(): boolean {
  return ctor() !== null;
}

/** D2: para sozinho depois de ~8 s sem fala nova ou 60 s no total. */
export const SILENCE_MS = 8_000;
export const MAX_LISTEN_MS = 60_000;

export interface ListenHandlers {
  /** Texto provisório (só para mostrar na tela). */
  onInterim: (text: string) => void;
  /** Fim da escuta: as frases finais (cada pausa é um pedaço) ou o erro do navegador. */
  onEnd: (finals: string[], error: string | null) => void;
  /**
   * Para sozinho esta quantidade de ms depois do último resultado, desde que já haja uma frase
   * final (ex.: um preço só). Não para na 1ª final: o Chrome Android às vezes fecha "15" antes
   * do "50" (os centavos se perdiam).
   */
  settleMs?: number;
}

/** Uma escuta. `stop()` encerra e entrega o que foi entendido; `abort()` descarta. */
export interface Listening {
  stop(): void;
  abort(): void;
}

export function listen(handlers: ListenHandlers): Listening | null {
  const Ctor = ctor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = 'pt-BR'; // D8
  rec.continuous = true;
  rec.interimResults = true; // D7: o provisório aparece só na tela
  rec.maxAlternatives = 1;
  const finals: string[] = [];
  let error: string | null = null;
  let ended = false;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const total = setTimeout(() => rec.stop(), MAX_LISTEN_MS);
  const quiet = () => {
    clearTimeout(silence);
    const settle = handlers.settleMs !== undefined && finals.length > 0;
    silence = setTimeout(() => rec.stop(), settle ? handlers.settleMs : SILENCE_MS);
  };
  const finish = (deliver: boolean) => {
    if (ended) return;
    ended = true;
    clearTimeout(silence);
    clearTimeout(total);
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    handlers.onInterim('');
    if (deliver) handlers.onEnd(finals.splice(0), error);
  };
  rec.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      const text = result?.[0]?.transcript ?? '';
      if (result?.isFinal) {
        if (text.trim()) finals.push(text);
      } else {
        interim += text;
      }
    }
    handlers.onInterim(interim.trim());
    quiet();
  };
  rec.onerror = (event) => {
    error = typeof event?.error === 'string' ? event.error : 'unknown';
  };
  rec.onend = () => finish(true);
  quiet();
  try {
    rec.start();
  } catch {
    error = 'start';
    finish(true);
    return null;
  }
  return {
    stop: () => rec.stop(),
    abort: () => {
      finish(false);
      try {
        rec.abort();
      } catch {
        /* já parou */
      }
    },
  };
}

/** Erro do navegador → mensagem simples (sem detalhes técnicos). */
export function speechErrorText(error: string): string {
  switch (error) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'O microfone não foi liberado. Libere nas configurações do navegador ou digite o item.';
    case 'no-speech':
      return 'Não ouvi nada. Toque no microfone e tente de novo, ou digite o item.';
    case 'audio-capture':
      return 'Não encontrei um microfone neste aparelho. Digite o item.';
    case 'network':
      return 'O reconhecimento de voz precisa de internet neste navegador. Digite o item.';
    case 'aborted':
      return '';
    default:
      return 'Não consegui entender. Tente de novo ou digite o item.';
  }
}
