import { useMemo, useState } from 'react';
import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Header } from '../../components/Header';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { Receipt } from '../../components/Receipt';
import { ReceiptShare } from '../../components/ReceiptShare';
import { PATHS, purchasePath } from '../../lib/access';
import type { Purchase } from '../../lib/api-types';
import { formatBRL, formatDateTime } from '../../lib/format';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { useRouter, useSearchParam } from '../../lib/navigation';
import { buildReceipt } from '../../lib/receipt/model';
import { Link } from '../../lib/router';

const newestFirst = (a: Purchase, b: Purchase) => b.finishedAt.localeCompare(a.finishedAt);
const isOver = (p: Purchase) => p.limitCents !== null && p.limitCents > 0 && p.totalCents > p.limitCents;

/** /historico — compras finalizadas (retratos imutáveis). */
export function HistoryPage() {
  const { view, loadError } = useListsState();
  const purchases = view ? [...view.purchases].sort(newestFirst) : [];
  return (
    <PageLayout header={<Header title="Histórico de compras" backTo={PATHS.home} />}>
      <div className="stack">
        <SyncStatus />
        {!view && !loadError && <p className="muted">Carregando…</p>}
        {!view && loadError && (
          <Alert variant="error">
            <p>{loadError}</p>
          </Alert>
        )}
        {view && purchases.length === 0 && (
          <p className="muted">Nenhuma compra finalizada ainda. Ao terminar uma compra, use “Finalizar compra” na lista.</p>
        )}
        {purchases.length > 0 && (
          <ul className="plain-list stack-sm" aria-label="Compras finalizadas">
            {purchases.map((p) => (
              <li key={p.id}>
                <Link className="card list-card__link purchase-card" to={purchasePath(p.id)}>
                  <span className="list-card__name"><bdi>{p.listName}</bdi></span>
                  <span className="meta">
                    {formatDateTime(p.finishedAt)} · {p.items.length === 1 ? '1 item' : `${p.items.length} itens`}
                    {p.marketName ? (
                      <>
                        {' · '}
                        <bdi>{p.marketName}</bdi>
                      </>
                    ) : null}
                  </span>
                  <span className="list-card__total">
                    {formatBRL(p.totalCents)} {isOver(p) && <Badge variant="danger">acima do limite</Badge>}
                  </span>{' '}
                  <span className="purchase-card__cta">Ver extrato ›</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <p className="meta">As compras ficam guardadas enquanto sua conta existir; você pode apagar cada uma.</p>
      </div>
    </PageLayout>
  );
}

/** /compra?id=… — extrato (cupom) de uma compra do histórico, com Compartilhar. */
export function PurchasePage() {
  const id = useSearchParam('id') ?? '';
  const store = useListsStore();
  const { navigate } = useRouter();
  const { view } = useListsState();
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const purchase = view?.purchases.find((p) => p.id === id);
  const receipt = useMemo(() => (purchase ? buildReceipt(purchase) : null), [purchase]);

  const onDelete = () => {
    const result = store.mutate([{ op: 'purchase.delete', id }]);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    navigate(PATHS.history);
  };

  return (
    <PageLayout header={<Header title={purchase?.listName ?? 'Compra'} backTo={PATHS.history} />}>
      <div className="stack">
        <SyncStatus />
        {!view && <p className="muted">Carregando…</p>}
        {view && !purchase && (
          <Alert variant="warning" title="Compra não encontrada">
            <p>Ela pode ter sido apagada do histórico.</p>
          </Alert>
        )}
        {purchase && receipt && (
          <>
            <Receipt receipt={receipt} />
            <ReceiptShare receipt={receipt} />
            {error && (
              <Alert variant="error">
                <p>{error}</p>
              </Alert>
            )}
            {confirming ? (
              <ConfirmBox
                text="Esta compra será apagada do histórico de vez."
                yes="Sim, apagar a compra"
                onYes={onDelete}
                onCancel={() => setConfirming(false)}
              />
            ) : (
              <Button variant="ghost" className="btn--ghost-danger" block onClick={() => setConfirming(true)}>
                Apagar do histórico
              </Button>
            )}
          </>
        )}
        <Link className="btn btn--secondary btn--block" to={PATHS.history}>
          Voltar para o histórico
        </Link>
      </div>
    </PageLayout>
  );
}
