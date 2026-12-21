import { useId, useState } from 'react';
import { promptInstall, useInstallMode } from '../lib/pwa/install';
import { IconDownload } from './Icon';

export const IOS_INSTALL_HELP = 'Toque em Compartilhar ⬆️ e depois em Adicionar à Tela de Início.';

/**
 * "Instalar app": some quando já está instalado ou quando o navegador não oferece a instalação.
 * `quiet` deixa o botão discreto (menu do app logado).
 */
export function InstallButton({ quiet = false }: { quiet?: boolean }) {
  const mode = useInstallMode();
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  if (mode === 'none') return null;

  const className = ['btn', quiet ? 'btn--ghost' : 'btn--secondary', 'btn--block', 'install-btn'].join(' ');
  if (mode === 'prompt') {
    return (
      <div className="install">
        <button type="button" className={className} onClick={() => void promptInstall()}>
          <IconDownload className="install-btn__icon" /> Instalar app
        </button>
      </div>
    );
  }
  return (
    <div className="install">
      <button
        type="button"
        className={className}
        aria-expanded={helpOpen}
        aria-controls={helpOpen ? helpId : undefined}
        onClick={() => setHelpOpen((open) => !open)}
      >
        <IconDownload className="install-btn__icon" /> Instalar app
      </button>
      {helpOpen && (
        <p id={helpId} className="install__help" role="note">
          {IOS_INSTALL_HELP}
        </p>
      )}
    </div>
  );
}
