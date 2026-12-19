import { formatVersion, APP_VERSION } from '../lib/version';
import { IconHeart } from './Icon';

export const AUTHOR_NAME = 'AllanZito';
export const AUTHOR_URL = 'https://www.linkedin.com/in/allan-melo-684158b8/';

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
        </span>
      </p>
    </footer>
  );
}
