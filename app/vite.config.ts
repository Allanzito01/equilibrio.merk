import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readGlobalHeaders } from './build/headers';
import { readAppVersion } from './build/version';

const headersFile = fileURLToPath(new URL('./public/_headers', import.meta.url));

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(readAppVersion()),
  },
  plugins: [
    react(),
    VitePWA({
      // Registro por arquivo externo (registerSW.js): compatível com CSP sem script inline.
      injectRegister: 'script',
      registerType: 'autoUpdate',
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
    headers: readGlobalHeaders(headersFile),
  },
  server: {
    port: 5173,
    // Os textos legais ficam em ../docs/legal (importados com ?raw).
    fs: { allow: ['.', '../docs/legal'] },
  },
});
