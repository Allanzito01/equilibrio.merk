import { describe, expect, it, vi } from 'vitest';
import { canShareImage, canShareNatively, shareReceipt, whatsappUrl, type ShareNavigator } from './share';

const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
const request = { title: 'Extrato · Feira', text: 'TOTAL   R$ 28,89', png, fileName: 'extrato-2026-12-12.png' };

function fakeNavigator({ files }: { files: boolean }) {
  const share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined);
  const canShare = vi.fn((data?: ShareData) => (data?.files ? files : true));
  return { share, canShare } satisfies ShareNavigator;
}

describe('compartilhar o extrato', () => {
  it('caminho 1 — com suporte a arquivos: PNG do cupom + texto', async () => {
    const nav = fakeNavigator({ files: true });
    expect(canShareImage(nav)).toBe(true);
    await expect(shareReceipt(request, nav)).resolves.toBe('shared-image');
    expect(nav.share).toHaveBeenCalledTimes(1);
    const data = nav.share.mock.calls[0]?.[0] as ShareData;
    expect(data.title).toBe('Extrato · Feira');
    expect(data.text).toBe('TOTAL   R$ 28,89');
    const [file] = data.files ?? [];
    expect(file).toBeInstanceOf(File);
    expect(file?.name).toBe('extrato-2026-12-12.png');
    expect(file?.type).toBe('image/png');
    expect(file?.size).toBe(4);
  });

  it('caminho 2 — sem suporte a arquivos: só o texto', async () => {
    const nav = fakeNavigator({ files: false });
    expect(canShareImage(nav)).toBe(false);
    await expect(shareReceipt(request, nav)).resolves.toBe('shared-text');
    expect(nav.share).toHaveBeenCalledWith({ title: 'Extrato · Feira', text: 'TOTAL   R$ 28,89' });
  });

  it('caminho 2 — sem canShare (navegador antigo) ou sem PNG pronto: só o texto', async () => {
    const share = vi.fn<(data: ShareData) => Promise<void>>().mockResolvedValue(undefined);
    await expect(shareReceipt(request, { share })).resolves.toBe('shared-text');
    const nav = fakeNavigator({ files: true });
    await expect(shareReceipt({ ...request, png: null }, nav)).resolves.toBe('shared-text');
    expect(nav.share).toHaveBeenCalledWith({ title: 'Extrato · Feira', text: 'TOTAL   R$ 28,89' });
  });

  it('caminho 3 — sem navigator.share: "unsupported" (a tela mostra Copiar texto e WhatsApp)', async () => {
    expect(canShareNatively({})).toBe(false);
    expect(canShareImage({})).toBe(false);
    await expect(shareReceipt(request, {})).resolves.toBe('unsupported');
    await expect(shareReceipt(request, undefined)).resolves.toBe('unsupported');
  });

  it('cancelar a janela de compartilhar não é erro', async () => {
    const nav = fakeNavigator({ files: true });
    nav.share.mockRejectedValueOnce(new DOMException('Share canceled', 'AbortError'));
    await expect(shareReceipt(request, nav)).resolves.toBe('cancelled');
  });

  it('outra falha (ex.: NotAllowedError) vira "failed" e a tela oferece as alternativas', async () => {
    const nav = fakeNavigator({ files: false });
    nav.share.mockRejectedValueOnce(new DOMException('No user activation', 'NotAllowedError'));
    await expect(shareReceipt(request, nav)).resolves.toBe('failed');
  });

  it('canShare que lança exceção conta como "sem arquivos"', () => {
    const nav = { share: vi.fn(), canShare: () => { throw new TypeError('bad'); } } as ShareNavigator;
    expect(canShareImage(nav)).toBe(false);
  });

  it('link do WhatsApp leva o texto codificado entre ``` (fonte monoespaçada)', () => {
    const url = whatsappUrl('TOTAL  R$ 1,00\nObrigado & até já?');
    expect(url.startsWith('https://wa.me/?text=')).toBe(true);
    expect(decodeURIComponent(url.slice('https://wa.me/?text='.length))).toBe('```\nTOTAL  R$ 1,00\nObrigado & até já?\n```');
    expect(url).not.toMatch(/\s/);
    expect(url.split('&')).toHaveLength(1);
  });
});
