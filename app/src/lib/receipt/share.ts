/*
 * Compartilhar o extrato (Web Share API), em 3 caminhos:
 *  1. navigator.share com arquivos: PNG do cupom + texto;
 *  2. navigator.share sem arquivos: só o texto;
 *  3. sem navigator.share (computador): a tela oferece "Copiar texto" e "Enviar pelo WhatsApp".
 * Cancelar a janela de compartilhamento (AbortError) não é erro.
 */

export type ShareOutcome = 'shared-image' | 'shared-text' | 'cancelled' | 'unsupported' | 'failed';

/** O pedaço do navigator que usamos (permite testar com um falso). */
export interface ShareNavigator {
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
}

export interface ShareRequest {
  title: string;
  text: string;
  /** PNG do cupom, se já foi gerado. */
  png?: Blob | null;
  fileName?: string;
}

const browserNavigator = (): ShareNavigator | undefined => (typeof navigator === 'undefined' ? undefined : navigator);

export function canShareNatively(nav: ShareNavigator | undefined = browserNavigator()): boolean {
  return typeof nav?.share === 'function';
}

/** O navegador aceita compartilhar um PNG? (Só testa; não abre nada.) */
export function canShareImage(nav: ShareNavigator | undefined = browserNavigator()): boolean {
  if (!canShareNatively(nav) || typeof nav?.canShare !== 'function' || typeof File === 'undefined') return false;
  try {
    return nav.canShare({ files: [new File([new Uint8Array(0)], 'extrato.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
}

const isAbort = (error: unknown) => typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';

export async function shareReceipt(request: ShareRequest, nav: ShareNavigator | undefined = browserNavigator()): Promise<ShareOutcome> {
  if (!nav || typeof nav.share !== 'function') return 'unsupported';
  const { title, text, png, fileName = 'extrato.png' } = request;
  try {
    if (png && typeof nav.canShare === 'function' && typeof File !== 'undefined') {
      const file = new File([png], fileName, { type: 'image/png' });
      const data: ShareData = { files: [file], title, text };
      if (nav.canShare(data)) {
        await nav.share(data);
        return 'shared-image';
      }
    }
    await nav.share({ title, text });
    return 'shared-text';
  } catch (error) {
    return isAbort(error) ? 'cancelled' : 'failed';
  }
}

/**
 * Link "Enviar pelo WhatsApp". O texto vai entre ``` para o WhatsApp mostrar em fonte
 * monoespaçada e manter as colunas do cupom.
 */
export function whatsappUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent('```\n' + text + '\n```')}`;
}
