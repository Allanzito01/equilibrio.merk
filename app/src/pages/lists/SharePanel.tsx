import { useState } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { ConfirmBox } from '../../components/ConfirmBox';
import { CopyButton } from '../../components/CopyButton';
import { Field } from '../../components/Field';
import type { ShareStatus } from '../../lib/api-types';
import { formatDateTime } from '../../lib/format';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { SHARE_MAX_DEVICES, shareUrl } from '../../lib/share/owner';

function statusText(share: ShareStatus | null | undefined): string {
  if (share === undefined) return 'Verificando se a lista tem um link…';
  if (!share) return 'Esta lista ainda não tem link.';
  if (share.status === 'active') return `Link ativo. Vale até ${formatDateTime(share.expiresAt)} ou até você finalizar a compra.`;
  if (share.status === 'cancelled') return `O último link foi cancelado${share.cancelledAt ? ` em ${formatDateTime(share.cancelledAt)}` : ''} e não vale mais.`;
  return 'O último link expirou e não vale mais.';
}

/**
 * Painel "Compartilhar" do dono: gerar (só com internet), copiar/enviar, validade, cancelar e os
 * aparelhos que abriram. O código do link aparece SÓ na resposta do share.create e vive apenas no
 * estado deste painel: fechou, sumiu (para mandar de novo, gere outro).
 */
export function SharePanel({ listId }: { listId: string }) {
  const store = useListsStore();
  const { shares, online } = useListsState();
  const share = shares[listId];
  const active = share?.status === 'active';
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'cancel' | 'renew' | null>(null);
  const [status, setStatus] = useState('');
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const noNet = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);
  // Ao fechar o painel, o código some (só aparece uma vez).
  const toggle = () => {
    if (open) setCode(null);
    setOpen(!open);
  };

  const generate = async () => {
    setBusy(true);
    setError(null);
    setConfirm(null);
    const result = await store.createShare(listId);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCode(result.code);
    setStatus('Link gerado. Copie ou envie agora: ele aparece só desta vez.');
  };

  const cancel = async () => {
    setBusy(true);
    setError(null);
    const result = await store.cancelShare(listId);
    setBusy(false);
    setConfirm(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCode(null);
    setStatus('Link cancelado. Quem tinha o link perdeu o acesso.');
  };

  const send = async (url: string) => {
    try {
      await navigator.share({ title: 'Lista de compras', text: 'Abra a lista de compras pelo link:', url });
    } catch {
      /* a pessoa desistiu do compartilhamento */
    }
  };

  const url = code ? shareUrl(code) : null;
  const devices = active ? share.devices : [];

  return (
    <section className="card stack-sm share" aria-labelledby="compartilhar">
      <h2 className="card__title" id="compartilhar">
        Compartilhar a lista
      </h2>
      <p className="meta" data-testid="share-status">
        {statusText(share)}
      </p>
      <Button variant="secondary" block aria-expanded={open} aria-controls={open ? 'share-panel' : undefined} onClick={toggle}>
        {open ? 'Fechar compartilhamento' : 'Compartilhar'}
      </Button>

      {open && (
      <div id="share-panel" className="stack-sm">
        <Alert variant="warning" title="Quem tiver o link pode ver e alterar esta lista">
          <p>
            Pode marcar itens, colocar preços, mudar quantidades, incluir itens e mandar itens para a lixeira. Não vê seu
            histórico nem seus mercados. Envie só para quem você confia.
          </p>
        </Alert>

        {url && (
          <div className="share__link stack-sm">
            <Field label="Link da lista" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
            <p className="meta">
              O link aparece só agora. Se fechar, para enviar de novo, gere outro (o anterior deixa de valer).
            </p>
            <div className="row share__actions">
              <CopyButton text={url} label="Copiar link" />
              {canShare && (
                <Button variant="secondary" onClick={() => void send(url)}>
                  Enviar…
                </Button>
              )}
            </div>
          </div>
        )}

        {active && (
          <div className="stack-sm">
            <h3 className="share__devices-title">
              Aparelhos que abriram ({share.sessions} de {SHARE_MAX_DEVICES})
            </h3>
            {devices.length === 0 ? (
              <p className="meta">Ninguém abriu o link ainda.</p>
            ) : (
              <ul className="share__devices">
                {devices.map((d, i) => (
                  <li key={`${d.createdAt}-${i}`}>
                    <strong>{d.nickname ? <bdi>{d.nickname}</bdi> : 'Sem apelido'}</strong>
                    <span className="meta"> · abriu em {formatDateTime(d.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {noNet && (
          <Alert variant="warning" title="Sem internet">
            <p>Para gerar ou cancelar o link é preciso estar com internet.</p>
          </Alert>
        )}
        {error && (
          <Alert variant="error">
            <p>{error}</p>
          </Alert>
        )}

        {confirm === 'cancel' ? (
          <ConfirmBox
            text="Quem tiver o link perde o acesso na hora. As alterações que já fizeram continuam na lista."
            yes="Sim, cancelar o link"
            busy={busy}
            onYes={() => void cancel()}
            onCancel={() => setConfirm(null)}
          />
        ) : confirm === 'renew' ? (
          <ConfirmBox
            text="O link atual deixa de valer e quem o abriu perde o acesso. Depois, envie o novo link."
            yes="Sim, gerar outro link"
            busy={busy}
            danger={false}
            onYes={() => void generate()}
            onCancel={() => setConfirm(null)}
          />
        ) : active ? (
          <div className="stack-sm">
            <Button variant="secondary" block disabled={noNet} onClick={() => setConfirm('renew')}>
              Gerar outro link
            </Button>
            <Button variant="ghost" className="btn--ghost-danger" block disabled={noNet} onClick={() => setConfirm('cancel')}>
              Cancelar link
            </Button>
          </div>
        ) : (
          <Button block loading={busy} disabled={noNet || share === undefined} onClick={() => void generate()}>
            Gerar link
          </Button>
        )}
        <p className="meta form-status" role="status">
          {status}
        </p>
      </div>
      )}
    </section>
  );
}
