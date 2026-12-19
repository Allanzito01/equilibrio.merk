import { useEffect, useRef, useState } from 'react';
import { captchaSiteKey, loadTurnstile, type TurnstileApi } from '../lib/captcha';
import { Alert } from './Alert';

/**
 * Verificação "não sou um robô" (Cloudflare Turnstile). Sem VITE_CAPTCHA_SITE_KEY não
 * desenha nada e não carrega nenhum script. `resetKey` muda → novo desafio (token usado).
 */
export function Captcha({ onToken, resetKey }: { onToken: (token: string | null) => void; resetKey: number }) {
  const siteKey = captchaSiteKey();
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string } | null>(null);
  const tokenCallback = useRef(onToken);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    tokenCallback.current = onToken;
  });

  useEffect(() => {
    if (!siteKey || !box.current) return;
    const el = box.current;
    let cancelled = false;
    loadTurnstile().then(
      (api) => {
        if (cancelled) return;
        const id = api.render(el, {
          sitekey: siteKey,
          theme: 'auto',
          language: 'pt-br',
          callback: (token) => tokenCallback.current(token),
          'expired-callback': () => tokenCallback.current(null),
          'error-callback': () => {
            tokenCallback.current(null);
            setFailed(true);
          },
        });
        widget.current = { api, id };
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
      if (widget.current) widget.current.api.remove(widget.current.id);
      widget.current = null;
    };
  }, [siteKey]);

  useEffect(() => {
    if (resetKey > 0 && widget.current) widget.current.api.reset(widget.current.id);
  }, [resetKey]);

  if (!siteKey) return null;
  return (
    <div className="captcha stack-sm">
      <div ref={box} className="captcha__box" data-testid="captcha" />
      {failed && (
        <Alert variant="error" live="polite">
          <p>Não foi possível carregar a verificação “não sou um robô”. Confira a internet e recarregue a página.</p>
        </Alert>
      )}
    </div>
  );
}
