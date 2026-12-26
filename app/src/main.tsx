import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AuthProvider } from './components/AuthProvider';
import { UpdateProvider } from './components/UpdateProvider';
import { RouterProvider } from './lib/router';
import { captureShareCode } from './lib/share/session';
import { startTheme } from './lib/theme';
import './lib/pwa/install'; // ouve o beforeinstallprompt desde o início (botão "Instalar app")
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/pages.css';
import './styles/screens.css';
import './styles/lists.css';
import './styles/receipt.css';
import './styles/credit-footer.css';
import './styles/update.css';
import './styles/theme.css';

// Parte 4 (D2): o código do link compartilhado (#c=) é lido e TIRADO da barra antes de tudo.
captureShareCode();
startTheme(); // tema escolhido em Minha conta (o index.html já aplicou antes de pintar)

const container = document.getElementById('root');
if (!container) throw new Error('Elemento #root não encontrado.');

createRoot(container).render(
  <StrictMode>
    <RouterProvider>
      <AuthProvider>
        <UpdateProvider>
          <App />
        </UpdateProvider>
      </AuthProvider>
    </RouterProvider>
  </StrictMode>,
);
