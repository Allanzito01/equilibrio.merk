import { useEffect, useRef, useState } from 'react';
import { useListsStore } from '../../lib/lists/context';
import { priceInputValue } from '../../lib/lists/money';
import { hasVoiceConsent, saveVoiceConsent } from '../../lib/voice/consent';
import { parsePriceBRL, spokenPrice } from '../../lib/voice/price';
import { listen, speechErrorText, speechSupported, type Listening } from '../../lib/voice/speech';
import { IconMic } from '../Icon';
import { MicNotice } from './Voice';

/**
 * 🎤 do campo de preço: fala o valor ("doze e noventa") e o campo é preenchido em BRL. Nada é
 * gravado nem enviado: o texto entendido só vira o valor do campo, que a pessoa confere e salva.
 * Sem suporte de voz, não aparece. Usa o mesmo aviso de primeiro uso da lista por voz.
 */
/** Pausa depois da última fala para encerrar a escuta do preço (centavos chegam um pouco depois). */
export const PRICE_SETTLE_MS = 1_500;

export function PriceMic({ itemName, onValue }: { itemName: string; onValue: (text: string) => void }) {
  const store = useListsStore();
  const [supported] = useState(speechSupported);
  const [phase, setPhase] = useState<'idle' | 'notice' | 'listening'>('idle');
  const [message, setMessage] = useState('');
  const session = useRef<Listening | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => () => session.current?.abort(), []);
  if (!supported) return null;

  const start = () => {
    let lastInterim = '';
    const s = listen({
      settleMs: PRICE_SETTLE_MS,
      onInterim: (text) => {
        if (text) lastInterim = text; // listen() limpa com '' no fim: guarda o último de verdade
      },
      onEnd: (finals, error) => {
        session.current = null;
        setPhase('idle');
        // com erro do navegador vale só o que já tinha virado final
        const spoken = spokenPrice(finals, error ? '' : lastInterim);
        if (!spoken) {
          setMessage(error ? priceError(error) : 'Não ouvi nada. Toque no microfone e fale o preço, ou digite.');
          return;
        }
        const cents = parsePriceBRL(spoken);
        if (cents === null) {
          setMessage('Não entendi o valor. Fale de novo, por exemplo "doze e noventa", ou digite.');
          return;
        }
        onValue(priceInputValue(cents));
        setMessage(`Preço preenchido: R$ ${priceInputValue(cents)}. Confira antes de salvar.`);
      },
    });
    if (!s) {
      setMessage('Não consegui ligar o reconhecimento de voz. Digite o preço.');
      return;
    }
    session.current = s;
    setPhase('listening');
    setMessage('Ouvindo… fale o preço.');
  };

  const onClick = () => {
    if (session.current) {
      session.current.stop();
      return;
    }
    if (!hasVoiceConsent(store.ownerId)) {
      setPhase('notice');
      setMessage('');
      return;
    }
    start();
  };

  const listening = phase === 'listening';
  return (
    <>
      <button
        ref={button}
        type="button"
        className={listening ? 'mic-btn mic-btn--on price-mic' : 'mic-btn price-mic'}
        aria-label={listening ? 'Parar de ouvir o preço' : `Falar o preço de ${itemName}`}
        onClick={onClick}
      >
        <IconMic width={24} height={24} />
      </button>
      <p className="meta price-mic__status" role="status" aria-live="polite">
        {message}
      </p>
      {phase === 'notice' && (
        <div className="price-mic__notice">
          <MicNotice
            onAccept={() => {
              saveVoiceConsent(store.ownerId);
              start();
              button.current?.focus();
            }}
            onDecline={() => {
              setPhase('idle');
              setMessage('Tudo bem. Digite o preço.');
              button.current?.focus();
            }}
          />
        </div>
      )}
    </>
  );
}

function priceError(error: string): string {
  return speechErrorText(error).replace('o item', 'o preço');
}
