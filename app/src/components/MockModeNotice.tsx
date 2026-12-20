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

  // Parte 4: o link do comprador de exemplo (código só no "banco" simulado, carregado ao tocar).
  const onOpenShared = async () => {
    const { SAMPLE_SHARE_CODE } = await import('../lib/mock-store');
    window.location.assign(`/compartilhada#c=${SAMPLE_SHARE_CODE}`);
  };

  return (
    <aside className="mock-notice" aria-label="Modo de teste">
      <p>
        <strong>Modo de teste.</strong> Os dados ficam só neste navegador e são de exemplo.
      </p>
      <p>
        Lista compartilhada: a conta <strong>ana</strong> já tem um link ativo da &quot;Compra do mês&quot;, aberto por
        &quot;Maria&quot;. Para ver a tela de quem recebe o link, use o botão abaixo (ou, como ana, gere um link em
        Compartilhar e abra-o em outra aba).
      </p>
      <Button variant="secondary" onClick={() => void onOpenShared()}>
        Abrir o link de exemplo do comprador
      </Button>
      <Button variant="secondary" loading={busy} onClick={() => void onReset()}>
        Zerar dados de teste
      </Button>
    </aside>
  );
}
