import { useState } from 'react';
import { Button } from './Button';

/** Copia um texto para a área de transferência e confirma em voz alta para o leitor de tela. */
export function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="copy">
      <Button variant="secondary" onClick={copy}>
        {state === 'copied' ? 'Copiado!' : label}
      </Button>
      <span className="copy__status" role="status">
        {state === 'copied' ? 'Copiado para a área de transferência.' : state === 'failed' ? 'Não foi possível copiar. Selecione o texto e copie manualmente.' : ''}
      </span>
    </div>
  );
}
