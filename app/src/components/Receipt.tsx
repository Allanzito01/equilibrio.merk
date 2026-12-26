import { useId, type ReactNode } from 'react';
import { formatBRL } from '../lib/format';
import {
  BRAND,
  groupLabel,
  itemCountLabel,
  itemDetail,
  itemValue,
  MISSING_TITLE,
  NOT_FISCAL,
  THANKS,
  type Receipt as ReceiptData,
  type ReceiptItem,
} from '../lib/receipt/model';

/** Linha "--------" do cupom: só visual. */
function Rule() {
  return (
    <div className="receipt__rule" aria-hidden="true">
      {'-'.repeat(64)}
    </div>
  );
}

function Row({ label, value, className }: { label: ReactNode; value: ReactNode; className?: string }) {
  return (
    <p className={['receipt__row', className].filter(Boolean).join(' ')}>
      <span>{label}</span> <span className="receipt__value">{value}</span>
    </p>
  );
}

function Items({ items, label, labelledBy }: { items: ReceiptItem[]; label?: string; labelledBy?: string }) {
  return (
    <ul className="receipt__items" aria-label={label} aria-labelledby={labelledBy}>
      {items.map((item, index) => (
        <li key={index} className="receipt__item">
          <span className="receipt__item-name">
            <bdi>{item.name}</bdi>
          </span>{' '}
          <span className="receipt__row">
            <span className="receipt__detail">{itemDetail(item)}</span> <span className="receipt__value">{itemValue(item)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Extrato da compra como cupom de impressora térmica: papel creme com picote, fonte
 * monoespaçada e colunas. Continua papel claro no tema escuro. A leitura é semântica
 * (título, lista de dados e listas de itens); os tracejados ficam escondidos do leitor de tela.
 */
export function Receipt({ receipt }: { receipt: ReceiptData }) {
  const uid = useId();
  const titleId = `${uid}-title`;
  return (
    <article className="receipt" aria-labelledby={titleId}>
      <div className="receipt__paper">
        <header className="receipt__head">
          <h2 className="receipt__brand" id={titleId}>
            <span className="sr-only">Extrato da compra ·</span> {BRAND}
          </h2>
          <p className="receipt__kicker" aria-hidden="true">
            EXTRATO DA COMPRA
          </p>
        </header>
        <Rule />
        <dl className="receipt__meta">
          <div>
            <dt>Mercado:</dt> <dd>{receipt.marketName ? <bdi>{receipt.marketName}</bdi> : 'não informado'}</dd>
          </div>
          <div>
            <dt>Lista:</dt>{' '}
            <dd>
              <bdi>{receipt.listName}</bdi>
            </dd>
          </div>
          <div>
            <dt>Data:</dt>{' '}
            <dd>
              <time dateTime={receipt.finishedAt}>{receipt.dateLabel}</time>
            </dd>
          </div>
        </dl>
        <Rule />
        <p className="receipt__row receipt__columns" aria-hidden="true">
          <span>QTD × PREÇO</span> <span>VALOR</span>
        </p>
        {receipt.grouped ? (
          <ul className="receipt__groups" aria-label="Itens da compra">
            {receipt.groups.map((group, index) => {
              const groupId = `${uid}-g${index}`;
              return (
                <li key={index} className="receipt__group">
                  <p className="receipt__group-name" id={groupId}>
                    <span aria-hidden="true">» </span>
                    <bdi>{groupLabel(group)}</bdi>
                  </p>
                  <Items items={group.items} labelledBy={groupId} />
                  {receipt.showSubtotals && (
                    <Row
                      className="receipt__subtotal"
                      label={
                        <>
                          Subtotal <bdi>{groupLabel(group)}</bdi>
                        </>
                      }
                      value={formatBRL(group.subtotalCents)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <Items items={receipt.groups[0]?.items ?? []} label="Itens da compra" />
        )}
        <Rule />
        <Row className="receipt__total" label="TOTAL" value={formatBRL(receipt.totalCents)} />
        <Row label="Itens" value={itemCountLabel(receipt.itemCount)} />
        {receipt.limitCents !== null && <Row label="Limite" value={formatBRL(receipt.limitCents)} />}
        {receipt.overLimit && <p className="receipt__over">passou do limite</p>}
        {receipt.missing.length > 0 && (
          <>
            <Rule />
            <section className="receipt__missing" aria-labelledby={`${uid}-missing`}>
              <h3 className="receipt__row receipt__missing-title" id={`${uid}-missing`}>
                <span>
                  {MISSING_TITLE} <span className="sr-only">no mercado</span>
                </span>{' '}
                <span className="receipt__value">{receipt.missing.length}</span>
              </h3>
              <ul className="receipt__items">
                {receipt.missing.map((item, index) => (
                  <li key={index} className="receipt__item">
                    <span className="receipt__item-name">
                      <bdi>{item.name}</bdi>
                    </span>{' '}
                    <span className="receipt__detail">{item.quantityLabel}</span>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
        <Rule />
        <p className="receipt__thanks">{THANKS}</p>
        <p className="receipt__fine">{NOT_FISCAL}</p>
      </div>
    </article>
  );
}
