import { useState } from 'react';
import { Checkbox } from '../../components/Checkbox';
import { formatBRL } from '../../lib/format';
import { itemTotal, SAMPLE_SUBLISTS, sublistTotal } from './sample-data';

/** Lista de compras FICTÍCIA — mostra o visual de sublistas, itens e preços. */
export function ExemploLista() {
  const [sublists, setSublists] = useState(SAMPLE_SUBLISTS);

  const toggle = (sublistId: string, itemId: string) => {
    const next = sublists.map((s) =>
      s.id !== sublistId ? s : { ...s, items: s.items.map((i) => (i.id === itemId ? { ...i, picked: !i.picked } : i)) },
    );
    setSublists(next);
  };

  return (
    <div className="stack">
      <div className="list-summary">
        <p className="list-summary__name">Compra do mês</p>
        <p className="muted">Mercado Bom Preço · sábado, 19/12</p>
      </div>
      {sublists.map((sublist) => {
        const picked = sublist.items.filter((i) => i.picked).length;
        return (
          <section key={sublist.id} className="sublist" aria-labelledby={`sub-${sublist.id}`}>
            <header className="sublist__header">
              <h3 className="sublist__title" id={`sub-${sublist.id}`}>
                {sublist.name}
              </h3>
              <p className="sublist__meta">
                <span>
                  {picked} de {sublist.items.length} no carrinho
                </span>
                <strong>{formatBRL(sublistTotal(sublist))}</strong>
              </p>
            </header>
            <ul className="sublist__items">
              {sublist.items.map((item) => (
                <li key={item.id} className={item.picked ? 'item item--picked' : 'item'}>
                  <Checkbox
                    className="item__check"
                    checked={item.picked}
                    onChange={() => toggle(sublist.id, item.id)}
                    label={<span className="item__name">{item.name}</span>}
                    description={`${item.quantity} × ${formatBRL(item.unitCents)}`}
                  />
                  <span className="item__price">{formatBRL(itemTotal(item))}</span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
