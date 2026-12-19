#!/usr/bin/env node
// Gera os ícones PNG provisórios do PWA a partir de um SVG, usando o Chromium do Playwright.
// Uso: npm run icons   (precisa de: npm run e2e:install)
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = fileURLToPath(new URL('../public/icons/', import.meta.url));
mkdirSync(out, { recursive: true });

// maskable: conteúdo dentro da "zona segura" (80% central), fundo cobrindo tudo.
const svg = ({ size, maskable }) => {
  const radius = maskable ? 0 : size * 0.22;
  const font = size * (maskable ? 0.42 : 0.56);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect width="${size}" height="${size}" rx="${radius}" fill="#1f8a4c"/>
    <text x="${size * 0.485}" y="${size * (maskable ? 0.64 : 0.69)}" font-family="Arial, Helvetica, sans-serif"
      font-size="${font}" font-weight="800" fill="#ffffff" text-anchor="middle">e.</text>
  </svg>`;
};

const icons = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-maskable-512.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: true },
];

const browser = await chromium.launch();
try {
  for (const icon of icons) {
    const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size } });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg(icon)}</body></html>`);
    await page.screenshot({ path: `${out}${icon.file}`, omitBackground: true });
    await page.close();
    console.log(`✔ public/icons/${icon.file}`);
  }
} finally {
  await browser.close();
}
