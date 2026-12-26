import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { securityHeaders } from './build/security-headers-plugin';
import { readAppVersion } from './build/version';
import { versionFile } from './build/version-file-plugin';

const appVersion = readAppVersion();

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    react(),
    // _headers final (CSP com o host exato do Supabase); também aplicado pelo vite preview
    securityHeaders(),
    // /version.json (versão da raiz): rede de segurança do aviso "Nova versão disponível"
    versionFile(appVersion),
    VitePWA({
      // Registro pelo app (virtual:pwa-register/react, em components/UpdateProvider.tsx): sem
      // script inline (CSP). 'prompt': o SW novo espera o OK do aviso "Nova versão disponível".
      injectRegister: false,
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        id: '/',
        name: 'equilibrio.merk',
        short_name: 'equilibrio.merk',
        description: 'Lista de compras com controle de gastos.',
        lang: 'pt-BR',
        dir: 'ltr',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#ffffff',
        theme_color: '#1f8a4c',
        categories: ['shopping', 'finance', 'productivity'],
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Nunca guardar em cache respostas da API/Supabase (dados pessoais e sessões).
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
        // Primeira visita: o SW assume a página na hora (offline desde o início, como no
        // 'autoUpdate' de antes). Nas atualizações o SW novo espera o OK: sem skipWaiting.
        clientsClaim: true,
      },
    }),
  ],
  build: {
    target: 'es2020',
    sourcemap: false,
  },
  preview: {
    port: 4391,
    strictPort: true,
  },
  server: {
    port: 5173,
    // Os textos legais ficam em ../docs/legal (importados com ?raw).
    fs: { allow: ['.', '../docs/legal'] },
  },
});
