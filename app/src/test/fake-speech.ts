/**
 * Web Speech API simulada (D9): um objeto falso em window.SpeechRecognition e
 * webkitSpeechRecognition. O teste "fala" com `say()` e encerra com `stop()`/`end()`.
 */
export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  lang = '';
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = 0;

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped += 1;
    this.end();
  }
  abort(): void {
    this.end();
  }
  end(): void {
    if (!this.started) return;
    this.started = false;
    this.onend?.();
  }
  /** Um resultado (final por padrão; `false` = provisório). */
  say(transcript: string, isFinal = true): void {
    this.onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal, length: 1, 0: { transcript } } } });
  }
  fail(error: string): void {
    this.onerror?.({ error });
    this.end();
  }
  static last(): FakeRecognition {
    const r = FakeRecognition.instances.at(-1);
    if (!r) throw new Error('nenhum reconhecimento foi criado');
    return r;
  }
}

export function installFakeSpeech(prefixed = false): void {
  FakeRecognition.instances = [];
  const w = window as unknown as Record<string, unknown>;
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
  w[prefixed ? 'webkitSpeechRecognition' : 'SpeechRecognition'] = FakeRecognition;
}

export function uninstallFakeSpeech(): void {
  const w = window as unknown as Record<string, unknown>;
  delete w.SpeechRecognition;
  delete w.webkitSpeechRecognition;
  FakeRecognition.instances = [];
}
