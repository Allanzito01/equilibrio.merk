import { useState, type FormEvent } from 'react';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import type { ShoppingList } from '../../lib/api-types';
import { parsePriceCents, priceInputValue } from '../../lib/lists/money';
import { useListsStore } from '../../lib/lists/context';
import { LIMIT_MAX_CENTS } from '../../lib/lists/money';
import { cleanName, LIST_NAME_MAX } from '../../lib/lists/ops';

/** Renomear a lista e definir/limpar o limite de gasto. */
export function ListSettings({ list, onDone }: { list: ShoppingList; onDone: (message: string) => void }) {
  const store = useListsStore();
  const [name, setName] = useState(list.name);
  const [limit, setLimit] = useState(priceInputValue(list.limitCents));
  const [error, setError] = useState<{ name?: string; limit?: string; form?: string }>({});

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const limitCents = parsePriceCents(limit);
    const errors: typeof error = {};
    if (!cleanName(name)) errors.name = 'Informe o nome da lista.';
    if (Number.isNaN(limitCents) || (limitCents !== null && limitCents > LIMIT_MAX_CENTS)) {
      errors.limit = 'Digite um valor em reais, por exemplo 300 ou 299,90 (ou deixe vazio).';
    }
    setError(errors);
    if (errors.name || errors.limit) return;
    const result = store.mutate([{ op: 'list.update', id: list.id, name: cleanName(name), limitCents }]);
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
      {error.form && <p className="field__error">{error.form}</p>}
      <Button type="submit" block>
        Salvar lista
      </Button>
    </form>
  );
}
