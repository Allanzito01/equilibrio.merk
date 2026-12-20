import { useState, type FormEvent } from 'react';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { SelectField } from '../../components/SelectField';
import type { ListOp, ShoppingList } from '../../lib/api-types';
import { parsePriceCents, priceInputValue } from '../../lib/lists/money';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { marketFormErrors } from '../../lib/lists/markets';
import { LIMIT_MAX_CENTS } from '../../lib/lists/money';
import { cleanName, LIST_NAME_MAX, MARKET_NAME_MAX, MAX_MARKETS } from '../../lib/lists/ops';
import { sortedMarkets } from '../../lib/lists/selectors';
import { newId } from '../../lib/lists/store';

const NO_MARKET = '';
/** Opção do select que mostra o campo de mercado novo. */
const NEW_MARKET = '__novo__';

/** Renomear a lista, definir/limpar o limite de gasto e escolher o mercado (Parte 3, D2). */
export function ListSettings({ list, onDone }: { list: ShoppingList; onDone: (message: string) => void }) {
  const store = useListsStore();
  const [name, setName] = useState(list.name);
  const [limit, setLimit] = useState(priceInputValue(list.limitCents));
  const { view } = useListsState();
  const markets = view ? sortedMarkets(view) : [];
  const current = markets.some((m) => m.id === list.marketId) ? (list.marketId as string) : NO_MARKET;
  const [marketId, setMarketId] = useState(current);
  const [newMarket, setNewMarket] = useState('');
  const [error, setError] = useState<{ name?: string; limit?: string; market?: string; form?: string }>({});

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const limitCents = parsePriceCents(limit);
    const errors: typeof error = {};
    if (!cleanName(name)) errors.name = 'Informe o nome da lista.';
    if (Number.isNaN(limitCents) || (limitCents !== null && limitCents > LIMIT_MAX_CENTS)) {
      errors.limit = 'Digite um valor em reais, por exemplo 300 ou 299,90 (ou deixe vazio).';
    }
    if (marketId === NEW_MARKET) errors.market = marketFormErrors(newMarket, '').name;
    setError(errors);
    if (errors.name || errors.limit || errors.market) return;
    const ops: ListOp[] = [];
    let chosen: string | null = marketId || null;
    if (marketId === NEW_MARKET) {
      chosen = newId();
      ops.push({ op: 'market.create', id: chosen, name: cleanName(newMarket) });
    }
    const sameMarket = chosen === (list.marketId ?? null);
    ops.push({ op: 'list.update', id: list.id, name: cleanName(name), limitCents, ...(sameMarket ? {} : { marketId: chosen }) });
    const result = store.mutate(ops);
    if (!result.ok) {
      setError({ form: result.message });
      return;
    }
    onDone('Lista atualizada.');
  };

  return (
    <form className="stack-sm list-settings" onSubmit={onSubmit} noValidate aria-label={`Editar a lista ${list.name}`}>
      <Field label="Nome da lista" value={name} maxLength={LIST_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={error.name} />
      <Field
        label="Limite de gasto (R$)"
        hint="Opcional. Deixe vazio para não usar limite."
        inputMode="decimal"
        value={limit}
        onChange={(e) => setLimit(e.target.value)}
        error={error.limit}
      />
      <SelectField
        label="Onde vou comprar"
        value={marketId}
        onChange={(e) => setMarketId(e.target.value)}
        options={[
          { value: NO_MARKET, label: 'Sem mercado' },
          ...markets.map((m) => ({ value: m.id, label: m.name })),
          ...(markets.length < MAX_MARKETS ? [{ value: NEW_MARKET, label: 'Novo mercado…' }] : []),
        ]}
      />
      {marketId === NEW_MARKET && (
        <Field
          label="Nome do mercado novo"
          placeholder="Ex.: Mercado do bairro"
          value={newMarket}
          maxLength={MARKET_NAME_MAX * 2}
          onChange={(e) => setNewMarket(e.target.value)}
          error={error.market}
        />
      )}
      {error.form && <p className="field__error">{error.form}</p>}
      <Button type="submit" block>
        Salvar lista
      </Button>
    </form>
  );
}
