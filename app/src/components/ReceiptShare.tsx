import { useEffect, useMemo, useState } from 'react';
import { receiptPng } from '../lib/receipt/image';
import { receiptFileName, receiptTitle, type Receipt } from '../lib/receipt/model';
import { canShareImage, canShareNatively, shareReceipt, whatsappUrl } from '../lib/receipt/share';
import { receiptLines, receiptText } from '../lib/receipt/text';
import { Button } from './Button';
import { CopyButton } from './CopyButton';
import { IconWhatsApp } from './Icon';

/**
 * "Compartilhar extrato": PNG do cupom + texto pelo compartilhamento do aparelho; sem
 * suporte a arquivos, só o texto; sem navigator.share, "Copiar texto" e "Enviar pelo WhatsApp".
 * O PNG é gerado ao abrir o extrato, para o toque em "Compartilhar" chamar navigator.share
 * na hora (o Safari exige que seja logo após o toque).
 */
export function ReceiptShare({ receipt }: { receipt: Receipt }) {
  const text = useMemo(() => receiptText(receipt), [receipt]);
  const native = canShareNatively();
  const [png, setPng] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [fallback, setFallback] = useState(!native);

  useEffect(() => {
    if (!canShareImage()) return;
    let alive = true;
    receiptPng(receiptLines(receipt))
      .then((blob) => alive && setPng(blob))
      .catch(() => undefined); // sem imagem, compartilha só o texto
    return () => {
      alive = false;
    };
  }, [receipt]);

  const onShare = async () => {
    setBusy(true);
    setStatus('');
    const outcome = await shareReceipt({ title: receiptTitle(receipt), text, png, fileName: receiptFileName(receipt) });
    setBusy(false);
    if (outcome === 'shared-image' || outcome === 'shared-text') setStatus('Extrato compartilhado.');
    else if (outcome === 'failed') {
      setStatus('Não foi possível abrir o compartilhamento. Copie o texto ou envie pelo WhatsApp.');
      setFallback(true);
    } else if (outcome === 'unsupported') setFallback(true);
    // 'cancelled': a pessoa fechou a janela; nada a avisar.
  };

  return (
    <section className="receipt-share stack-sm" aria-label="Compartilhar extrato">
      {native && (
        <Button block onClick={() => void onShare()} loading={busy}>
          Compartilhar extrato
        </Button>
      )}
      {fallback && (
        <div className="receipt-share__fallback">
          <CopyButton text={text} label="Copiar texto" />
          <a className="btn btn--secondary receipt-share__whatsapp" href={whatsappUrl(text)} target="_blank" rel="noopener noreferrer">
            <IconWhatsApp />
            Enviar pelo WhatsApp <span className="sr-only">(abre em nova aba)</span>
          </a>
        </div>
      )}
      <p className="meta" role="status">
        {status}
      </p>
    </section>
  );
}
