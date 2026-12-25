import { useEffect, useRef, type FormEvent } from 'react';
import { UNITS, type Unit } from '../../lib/api-types';
import { getNotice, withoutButtons } from '../../lib/legal';
import { UNIT_LABEL } from '../../lib/lists/money';
import { ITEM_NAME_MAX } from '../../lib/lists/ops';
import type { VoiceState } from '../../lib/voice/useVoice';
import { Button } from '../Button';
import { Field } from '../Field';
import { IconMic } from '../Icon';
import { Markdown } from '../Markdown';
import { SelectField } from '../SelectField';

const UNIT_OPTIONS = UNITS.map((u) => ({ value: u, label: UNIT_LABEL[u] }));

/** Avisos §4 `aviso-microfone`, texto exato do arquivo publicado (o título vira o cabeçalho). */
function microphoneNotice(): { title: string; body: string } {
  const text = withoutButtons(getNotice('aviso-microfone') ?? '');
  const [first = '', ...rest] = text.split('\n');
  const title = /^\*\*(.+)\*\*\s*$/.exec(first.trim())?.[1];
  return title ? { title, body: rest.join('\n').trim() } : { title: 'Antes de usar a voz', body: text };
}

/** O mesmo aviso de primeiro uso (texto exato), para outros microfones da tela (ex.: o do preço). */
export function MicNotice({ onAccept, onDecline }: { onAccept: () => void; onDecline: () => void }) {
  const notice = microphoneNotice();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <section className="card stack-sm voice-notice" aria-labelledby="price-voice-notice-title">
      <h3 className="voice-notice__title" id="price-voice-notice-title" tabIndex={-1} ref={title}>
        {notice.title}
      </h3>
      <Markdown source={notice.body} />
      <div className="voice__actions">
        <Button onClick={onAccept}>Usar a voz</Button>
        <Button variant="secondary" onClick={onDecline}>
          Agora não
        </Button>
      </div>
    </section>
  );
}

/** D2: botão de microfone ao lado de "Adicionar item" (some sem suporte). */
export function MicButton({ voice }: { voice: VoiceState }) {
  const { supported, phase, onMic, bindMic } = voice;
  if (!supported) return null;
  const on = phase === 'listening';
  return (
    <button
      ref={bindMic}
      type="button"
      className={on ? 'mic-btn mic-btn--on' : 'mic-btn'}
      aria-label={on ? 'Parar de ouvir' : 'Falar os itens'}
      onClick={onMic}
    >
      <IconMic width={24} height={24} />
    </button>
  );
}

/** D2: sem suporte, uma dica curta no lugar do botão. */
export function VoiceHint({ voice }: { voice: VoiceState }) {
  if (voice.supported) return null;
  return <p className="meta voice-hint">Seu navegador não reconhece voz; digite o item.</p>;
}

/** Aviso de primeiro uso, "Ouvindo…", resumo editável (D5) e "Desfazer" (D6). */
export function VoicePanel({ voice }: { voice: VoiceState }) {
  const focusTarget = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (voice.phase === 'notice' || voice.phase === 'review') focusTarget.current?.focus();
  }, [voice.phase]);

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    voice.confirm();
  };

  const notice = voice.phase === 'notice' ? microphoneNotice() : null;

  return (
    <div className="voice stack-sm">
      <p className="meta voice__status" role="status" aria-live="polite">
        {voice.message}
      </p>
      {voice.phase === 'listening' && (
        <p className="voice__listening" data-testid="voice-interim">
          <span className="voice__dot" aria-hidden="true" />
          {voice.interim ? `“${voice.interim}”` : 'Ouvindo…'}
        </p>
      )}

      {notice && (
        <section className="card stack-sm voice-notice" aria-labelledby="voice-notice-title">
          <h2 className="voice-notice__title" id="voice-notice-title" tabIndex={-1} ref={focusTarget}>
            {notice.title}
          </h2>
          <Markdown source={notice.body} />
          <div className="voice__actions">
            <Button onClick={voice.accept}>Usar a voz</Button>
            <Button variant="secondary" onClick={voice.decline}>
              Agora não
            </Button>
          </div>
        </section>
      )}

      {voice.phase === 'review' && (
        <form className="card stack-sm voice-review" aria-labelledby="voice-review-title" onSubmit={onSubmit} noValidate>
          <h2 className="voice-review__title" id="voice-review-title" tabIndex={-1} ref={focusTarget}>
            Confira os itens falados
          </h2>
          <ol className="voice-review__list">
            {voice.rows.map((row, i) => (
              <li key={row.key} className="voice-row">
                <Field
                  className="voice-row__name"
                  label={`Item ${i + 1}`}
                  value={row.name}
                  maxLength={ITEM_NAME_MAX}
                  onChange={(e) => voice.updateRow(row.key, { name: e.target.value })}
                  error={row.nameError}
                />
                <div className="voice-row__line">
                  <Field
                    className="voice-row__qty"
                    label="Quantidade"
                    inputMode="decimal"
                    autoComplete="off"
                    value={row.quantity}
                    onChange={(e) => voice.updateRow(row.key, { quantity: e.target.value })}
                    error={row.quantityError}
                  />
                  <SelectField
                    className="voice-row__unit"
                    label="Unidade"
                    value={row.unit}
                    onChange={(e) => voice.updateRow(row.key, { unit: e.target.value as Unit })}
                    options={UNIT_OPTIONS}
                  />
                  <Button variant="ghost" className="voice-row__remove" aria-label={`Tirar o item ${i + 1}`} onClick={() => voice.removeRow(row.key)}>
                    Tirar
                  </Button>
                </div>
              </li>
            ))}
          </ol>
          <div className="voice__actions">
            <Button type="submit">Adicionar</Button>
            <Button variant="secondary" onClick={voice.cancel}>
              Cancelar
            </Button>
          </div>
        </form>
      )}

      {voice.undo && (
        <div className="voice-undo" role="status" aria-live="polite">
          <span>{voice.undo.text}</span>
          <Button variant="secondary" onClick={voice.undoNow}>
            Desfazer
          </Button>
        </div>
      )}
    </div>
  );
}
