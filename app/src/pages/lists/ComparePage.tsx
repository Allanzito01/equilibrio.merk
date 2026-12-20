import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Header } from '../../components/Header';
import { IconCheck } from '../../components/Icon';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { compareIdFrom, listPath, PATHS } from '../../lib/access';
import { formatBRL } from '../../lib/format';
import { useListsState } from '../../lib/lists/context';
import { formatQuantity, UNIT_LABEL } from '../../lib/lists/money';
import { formatDayMonth, formatUnitPrice } from '../../lib/lists/price-format';
import { compareMarkets } from '../../lib/lists/prices';
import { listContent, sortedMarkets, type ListContent } from '../../lib/lists/selectors';
import { useListPrices } from '../../lib/lists/use-prices';
import { useRouter } from '../../lib/navigation';
import { Link } from '../../lib/router';

/** /listas/:id/comparar — quanto a lista custaria em cada mercado, pelo último preço pago lá (D6). */
export function ComparePage() {
  const { path } = useRouter();
  const id = compareIdFrom(path) ?? '';
  const { view, loadError } = useListsState();
  const content = view ? listContent(view, id) : null;

  if (!view || !content) {
    return (
      <PageLayout header={<Header title="Comparar mercados" backTo={PATHS.home} />}>
        <div className="stack">
          <SyncStatus />
          {!view && !loadError && <p className="muted">Carregando…</p>}
          {!view && loadError && (
            <Alert variant="error">
              <p>{loadError}</p>
            </Alert>
          )}
          {view && (
            <Alert variant="warning" title="Lista não encontrada">
              <p>Ela pode ter sido apagada ou estar na lixeira.</p>
            </Alert>
          )}
        </div>
      </PageLayout>
    );
  }
  return <Comparison content={content} />;
}

function Comparison({ content }: { content: ListContent }) {
  const { view } = useListsState();
  const { list, items } = content;
  const { index, cache, staleSince } = useListPrices(list.id, items);
  const result = compareMarkets(items, index, view ? sortedMarkets(view) : []);
  const itemsLabel = (n: number) => (n === 1 ? '1 item' : `${n} itens`);

  return (
    <PageLayout header={<Header title="Comparar mercados" backTo={listPath(list.id)} />}>
      <div className="stack">
        <SyncStatus />
        <p className="muted">
          Quanto a lista <strong><bdi>{list.name}</bdi></strong> custaria em cada mercado, pelo último preço que você pagou lá. É só uma
          referência: <strong>confira no caixa</strong>.
        </p>
        {staleSince && (
          <p className="meta" data-testid="prices-date">
            Preços de {formatDayMonth(staleSince)} (guardados no aparelho).
          </p>
        )}
        {!cache && <p className="muted">Buscando os preços…</p>}

        {cache && items.length === 0 && <p className="muted">A lista está vazia.</p>}
        {cache && items.length > 0 && result.markets.length === 0 && (
          <Alert variant="info" title="Ainda sem preços de mercados">
            <p>Ao finalizar uma compra, escolha o mercado: os preços pagos passam a aparecer aqui.</p>
          </Alert>
        )}
        {result.markets.length > 0 && !result.anyComplete && (
          <Alert variant="warning" title="Faltam preços">
            <p>Nenhum mercado tem preço de todos os itens. Os totais abaixo somam só os itens com preço em cada um.</p>
          </Alert>
        )}

        {result.markets.length > 0 && (
          <section className="stack-sm" aria-labelledby="por-mercado">
            <h2 className="section-title" id="por-mercado">
              Por mercado
            </h2>
            <ol className="plain-list stack-sm" aria-label="Mercados comparados">
              {result.markets.map((m) => (
                <li key={m.marketId} className={m.cheapest ? 'card compare compare--best' : 'card compare'}>
                  <div className="row row--between">
                    <p className="compare__name"><bdi>{m.marketName}</bdi></p>
                    {m.cheapest && (
                      <Badge variant="success">
                        <IconCheck width={16} height={16} aria-hidden="true" /> Mais barato
                      </Badge>
                    )}
                  </div>
                  <div className="row row--between compare__numbers">
                    <span className="meta">
                      {m.covered} de {itemsLabel(result.total)}
                      {m.covered < result.total ? ' com preço' : ''}
                    </span>
                    <strong className="compare__total">{formatBRL(m.totalCents)}</strong>
                  </div>
                </li>
              ))}
            </ol>
          </section>
        )}

        {result.markets.length > 0 && (
          <section className="stack-sm" aria-labelledby="por-item">
            <h2 className="section-title" id="por-item">
              Mais barato por item
            </h2>
            <ul className="plain-list card compare-items" aria-label="Mais barato por item">
              {result.items.map(({ item, best }) => (
                <li key={item.id} className="compare-items__row">
                  <div>
                    <p className="compare-items__name"><bdi>{item.name}</bdi></p>
                    <p className="meta">
                      {formatQuantity(item.quantity)} {UNIT_LABEL[item.unit]}
                      {best ? ` · ${formatUnitPrice(best.unitPriceCents, best.baseUnit)}` : ''}
                    </p>
                  </div>
                  <div className="compare-items__best">
                    {best ? (
                      <>
                        <span className="compare-items__market"><bdi>{best.marketName}</bdi></span>
                        <strong>{formatBRL(best.lineCents)}</strong>
                      </>
                    ) : (
                      <span className="meta">sem preço em mercados</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <p className="meta">
          Os preços vêm só das suas compras finalizadas. Itens com unidades diferentes (por exemplo, &quot;un&quot; e &quot;kg&quot;) não se
          comparam.
        </p>
        <Link className="btn btn--secondary btn--block" to={listPath(list.id)}>
          Voltar para a lista
        </Link>
      </div>
    </PageLayout>
  );
}
