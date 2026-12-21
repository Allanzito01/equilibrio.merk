#!/usr/bin/env node
// Gera os ícones PNG do PWA a partir do logo B2 (sacola com "e"), usando o Chromium do Playwright.
// Fonte: src/assets/logo-b2.svg (cópia de docs/design/logo/opcao-b2.svg). O favicon (public/favicon.svg)
// é uma versão simplificada do mesmo desenho, para ficar legível a 16 e 32 px.
// Uso: npm run icons   (precisa de: npm run e2e:install)
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = fileURLToPath(new URL('../public/icons/', import.meta.url));
const logo = readFileSync(fileURLToPath(new URL('../src/assets/logo-b2.svg', import.meta.url)), 'utf8');
mkdirSync(out, { recursive: true });

// O símbolo do B2 já fica dentro da "zona segura" do maskable (círculo de 40% do lado).
// maskable/apple: o fundo cobre o quadrado todo (o sistema recorta); os outros têm cantos arredondados.
const svg = ({ size, maskable }) => {
  if (!/rx="112"/.test(logo)) throw new Error('logo-b2.svg: esperava o fundo <rect … rx="112">');
  return logo
    .replace('<svg ', `<svg width="${size}" height="${size}" `)
    .replace('rx="112"', maskable ? 'rx="0"' : 'rx="112"');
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
