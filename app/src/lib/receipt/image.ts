import { RECEIPT_COLUMNS } from './model';
import type { ReceiptLine } from './text';

/*
 * PNG do cupom desenhado em <canvas> próprio (sem biblioteca): papel creme com picote
 * em cima e embaixo, texto monoespaçado das mesmas linhas do texto compartilhado.
 * Fundo cinza claro em volta do papel (PNG transparente aparece preto em alguns apps).
 */

export const MONO_STACK = 'ui-monospace, "SFMono-Regular", "Cascadia Mono", "Segoe UI Mono", Menlo, Consolas, "Liberation Mono", "DejaVu Sans Mono", monospace';
export const PAPER = '#fffdf5';
export const INK = '#1c1b18';
const BACKDROP = '#e6e9e7';

const FONT_SIZE = 16;
const LINE_HEIGHT = 22;
const PADDING = 24;
const MARGIN = 20;
const TOOTH = 8;
const SCALE = 2;

/** Contorno do papel com dentes de serra em cima e embaixo. */
function paperPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) {
  const teeth = Math.max(1, Math.round(w / (TOOTH * 2)));
  const step = w / teeth;
  ctx.beginPath();
  ctx.moveTo(x, y + TOOTH);
  for (let i = 0; i < teeth; i++) {
    ctx.lineTo(x + i * step + step / 2, y);
    ctx.lineTo(x + (i + 1) * step, y + TOOTH);
  }
  ctx.lineTo(x + w, y + h - TOOTH);
  for (let i = teeth; i > 0; i--) {
    ctx.lineTo(x + i * step - step / 2, y + h);
    ctx.lineTo(x + (i - 1) * step, y + h - TOOTH);
  }
  ctx.closePath();
}

/** Desenha o cupom e devolve o PNG; null se o navegador não tiver canvas 2D. */
export async function receiptPng(lines: readonly ReceiptLine[], columns = RECEIPT_COLUMNS, doc: Document = document): Promise<Blob | null> {
  const canvas = doc.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const font = (strong?: boolean) => `${strong ? '700 ' : ''}${FONT_SIZE}px ${MONO_STACK}`;
  ctx.font = font();
  const charWidth = ctx.measureText('0').width || FONT_SIZE * 0.6;
  const paperW = Math.ceil(PADDING * 2 + charWidth * columns);
  const paperH = TOOTH * 2 + PADDING * 2 + lines.length * LINE_HEIGHT;
  const width = paperW + MARGIN * 2;
  const height = paperH + MARGIN * 2;
  canvas.width = width * SCALE;
  canvas.height = height * SCALE;
  ctx.scale(SCALE, SCALE);

  ctx.fillStyle = BACKDROP;
  ctx.fillRect(0, 0, width, height);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.18)';
  ctx.shadowBlur = 8;
  ctx.shadowOffsetY = 2;
  paperPath(ctx, MARGIN, MARGIN, paperW, paperH);
  ctx.fillStyle = PAPER;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = INK;
  ctx.textBaseline = 'middle';
  lines.forEach((line, i) => {
    ctx.font = font(line.strong);
    ctx.fillText(line.text, MARGIN + PADDING, MARGIN + TOOTH + PADDING + i * LINE_HEIGHT + LINE_HEIGHT / 2);
  });

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
