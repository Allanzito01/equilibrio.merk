import { useState } from 'react';
import { Button } from './Button';

/**
 * Aviso discreto das telas de entrada no modo SIMULADO (VITE_API_MOCK=true, nunca em produção).
 * Quem usa deve renderizar só com `isMockEnabled()`: assim, no build de produção, o aviso e o
 * "banco" simulado nem entram no pacote.
 */
export function MockModeNotice({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [busy, setBusy] = useState(false);

  const onReset = async () => {
    setBusy(true);
    const { resetMockDb } = await import('../lib/mock-store');
    resetMockDb();
    reload();
  };

  return (
    <aside className="mock-notice" aria-label="Modo de teste">
      <p>
        <strong>Modo de teste.</strong> Os dados ficam só neste navegador e são de exemplo.
      </p>
      <Button variant="secondary" loading={busy} onClick={() => void onReset()}>
        Zerar dados de teste
      </Button>
    </aside>
  );
}
