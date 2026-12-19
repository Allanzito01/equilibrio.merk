import { useState } from 'react';
import { getNotice, readVersion, withoutButtons } from '../lib/legal';
import { Button } from './Button';
import { Markdown } from './Markdown';
import avisosMd from '../../../docs/legal/avisos.md?raw';

export const COOKIE_NOTICE_KEY = 'equilibrio-merk-aviso-cookies';
const NOTICE_VERSION = readVersion(avisosMd) ?? '1.0';

function alreadySeen(): boolean {
  try {
    return localStorage.getItem(COOKIE_NOTICE_KEY) === NOTICE_VERSION;
  } catch {
    return false;
  }
}

/**
 * Aviso de cookies/armazenamento essencial (texto de docs/legal/avisos.md, `aviso-cookies`).
 * Só informa — armazenamento essencial não exige consentimento. "Entendi" guarda a versão vista.
 */
export function CookieNotice() {
  const [visible, setVisible] = useState(() => !alreadySeen());
  if (!visible) return null;
  const text = withoutButtons(getNotice('aviso-cookies') ?? '');
  const dismiss = () => {
    try {
      localStorage.setItem(COOKIE_NOTICE_KEY, NOTICE_VERSION);
    } catch {
      /* sem armazenamento: só esconde nesta visita */
    }
    setVisible(false);
  };
  return (
    <section className="cookie-notice" aria-label="Aviso de cookies">
      <div className="cookie-notice__inner">
        <Markdown source={text} className="cookie-notice__text" />
        <Button onClick={dismiss}>Entendi</Button>
      </div>
    </section>
  );
}
