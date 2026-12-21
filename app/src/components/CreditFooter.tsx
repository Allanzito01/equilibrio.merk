import { formatVersion, APP_VERSION } from '../lib/version';
import { IconGitHub, IconHeart, IconLinkedIn, IconWhatsApp } from './Icon';

export const AUTHOR_NAME = 'AllanZito';
export const AUTHOR_URL = 'https://www.linkedin.com/in/allan-melo-684158b8/';
export const WHATSAPP_URL = 'https://wa.me/5521965087659';
export const GITHUB_URL = 'https://github.com/Allanzito01';

/** Contatos do desenvolvedor no rodapé (ícones próprios; a CSP não deixa carregar de fora). */
const CONTACTS = [
  { href: WHATSAPP_URL, label: 'WhatsApp do desenvolvedor (abre em nova aba)', Icon: IconWhatsApp },
  { href: GITHUB_URL, label: 'GitHub do desenvolvedor (abre em nova aba)', Icon: IconGitHub },
  { href: AUTHOR_URL, label: 'LinkedIn do desenvolvedor (abre em nova aba)', Icon: IconLinkedIn },
] as const;

export interface CreditFooterProps {
  version?: string;
  /** Permite fixar o ano em testes; padrão: ano atual. */
  year?: number;
}

/** Rodapé de crédito presente em todas as telas (visual igual ao do Descomplica.tech). */
export function CreditFooter({ version = APP_VERSION, year = new Date().getFullYear() }: CreditFooterProps) {
  return (
    <footer className="credit-footer">
      <p className="credit-footer__info">
        <span className="credit-footer__copyright">
          © {year}{' '}
          <strong>
            equilibrio<span className="tech">.merk</span>
          </strong>{' '}
          <span className="badge-version">{formatVersion(version)}</span>
        </span>
        <span className="credit-footer__divider" aria-hidden="true">
          |
        </span>
        <span className="credit-footer__by">
          Desenvolvido com <IconHeart className="credit-footer__heart" />
          <span className="sr-only">amor</span> por{' '}
          <a className="credit-footer__link" href={AUTHOR_URL} target="_blank" rel="noopener noreferrer">
            {AUTHOR_NAME}
          </a>
          <span className="credit-footer__social">
            {CONTACTS.map(({ href, label, Icon }) => (
              <a key={label} className="credit-footer__icon" href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
                <Icon width={18} height={18} />
              </a>
            ))}
          </span>
        </span>
      </p>
    </footer>
  );
}
