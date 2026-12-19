import type { PasswordCheck } from '../lib/password';
import { IconCheck, IconInfo } from './Icon';

export function PasswordChecks({ checks, id }: { checks: PasswordCheck[]; id?: string }) {
  return (
    <ul className="checks" id={id} aria-label="Regras da senha">
      {checks.map((c) => (
        <li key={c.id} className={c.ok ? 'checks--ok' : undefined}>
          {c.ok ? <IconCheck /> : <IconInfo />}
          <span>
            {c.label}
            <span className="sr-only">{c.ok ? ' (atendida)' : ' (falta)'}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}
