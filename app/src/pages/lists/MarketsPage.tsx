import { useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { PATHS } from '../../lib/access';
import type { Market } from '../../lib/api-types';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { marketFormErrors } from '../../lib/lists/markets';
import { cleanName, isolate, MARKET_NAME_MAX, MARKET_NOTE_MAX, MAX_MARKETS } from '../../lib/lists/ops';
import { sortedMarkets } from '../../lib/lists/selectors';
import { newId } from '../../lib/lists/store';

/** /mercados — os mercados da própria pessoa (criar, renomear, observação, apagar). */
export function MarketsPage() {
  const store = useListsStore();
  const { view, loadError } = useListsState();
  const [status, setStatus] = useState('');
  const markets = view ? sortedMarkets(view) : [];
  const full = markets.length >= MAX_MARKETS;

  return (
    <PageLayout header={<Header title="Meus mercados" backTo={PATHS.home} />}>
      <div className="stack">
        <SyncStatus />
        <p className="muted">
          Cadastre onde você costuma comprar. O app guarda o preço que você pagou em cada um para mostrar o último preço e
          comparar mercados — só com as suas compras.
        </p>
        {view && (
          <NewMarketForm
            disabled={full}
            count={markets.length}
            onCreate={(name, note) => {
              const result = store.mutate([{ op: 'market.create', id: newId(), name, note }]);
              setStatus(result.ok ? `Mercado "${isolate(name)}" criado.` : result.message);
              return result.ok;
            }}
          />
        )}
        <p className="meta form-status" role="status">
          {status}
        </p>
        {!view && !loadError && <p className="muted">Carregando…</p>}
        {!view && loadError && (
          <Alert variant="error">
            <p>{loadError}</p>
          </Alert>
        )}
        {view && markets.length === 0 && <p className="muted">Você ainda não cadastrou mercados.</p>}
        {markets.length > 0 && (
          <ul className="plain-list stack-sm" aria-label="Mercados">
            {markets.map((market) => (
              <MarketRow key={market.id} market={market} onStatus={setStatus} />
            ))}
          </ul>
        )}
      </div>
    </PageLayout>
  );
}

function NewMarketForm({
  disabled,
  count,
  onCreate,
}: {
  disabled: boolean;
  count: number;
  onCreate: (name: string, note: string | null) => boolean;
}) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<{ name?: string; note?: string }>({});

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const next = marketFormErrors(name, note);
    setErrors(next);
    if (next.name || next.note) return;
    if (onCreate(cleanName(name), cleanName(note) || null)) {
      setName('');
      setNote('');
    }
  };

  return (
    <form className="card stack-sm" onSubmit={onSubmit} noValidate aria-label="Novo mercado">
      <div className="row row--between">
        <h2 className="card__title">Novo mercado</h2>
        <span className="meta">
          {count} de {MAX_MARKETS}
        </span>
      </div>
      {disabled ? (
        <p className="muted">Você chegou ao limite de {MAX_MARKETS} mercados. Apague um para cadastrar outro.</p>
      ) : (
        <>
          <Field label="Nome do mercado" placeholder="Ex.: Mercado do bairro" value={name} maxLength={MARKET_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={errors.name} />
          <Field
            label="Observação (opcional)"
            hint="Por exemplo, o bairro ou a unidade."
            value={note}
            maxLength={MARKET_NOTE_MAX * 2}
            onChange={(e) => setNote(e.target.value)}
            error={errors.note}
          />
          <Button type="submit" block>
            Cadastrar mercado
          </Button>
        </>
      )}
    </form>
  );
}

function MarketRow({ market, onStatus }: { market: Market; onStatus: (s: string) => void }) {
  const store = useListsStore();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [name, setName] = useState(market.name);
  const [note, setNote] = useState(market.note ?? '');
  const [errors, setErrors] = useState<{ name?: string; note?: string }>({});

  const onSave = (event: FormEvent) => {
    event.preventDefault();
    const next = marketFormErrors(name, note);
    setErrors(next);
    if (next.name || next.note) return;
    const result = store.mutate([{ op: 'market.update', id: market.id, name: cleanName(name), note: cleanName(note) || null }]);
    onStatus(result.ok ? 'Mercado salvo.' : result.message);
    if (result.ok) setEditing(false);
  };

  const onDelete = () => {
    const result = store.mutate([{ op: 'market.delete', id: market.id }]);
    setConfirming(false);
    onStatus(result.ok ? `Mercado "${isolate(market.name)}" apagado.` : result.message);
  };

  return (
    <li className="card stack-sm market">
      <div className="row row--between">
        <div>
          <p className="market__name"><bdi>{market.name}</bdi></p>
          {market.note && <p className="meta">{market.note}</p>}
        </div>
        <Button variant="ghost" aria-expanded={editing} aria-label={`${editing ? 'Fechar' : 'Editar'} ${market.name}`} onClick={() => setEditing((v) => !v)}>
          {editing ? 'Fechar' : 'Editar'}
        </Button>
      </div>
      {editing && (
        <form className="stack-sm" onSubmit={onSave} noValidate aria-label={`Editar o mercado ${market.name}`}>
          <Field label="Nome do mercado" value={name} maxLength={MARKET_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={errors.name} />
          <Field label="Observação (opcional)" value={note} maxLength={MARKET_NOTE_MAX * 2} onChange={(e) => setNote(e.target.value)} error={errors.note} />
          <Button type="submit" block>
            Salvar mercado
          </Button>
          {confirming ? (
            <ConfirmBox
              text={`"${isolate(market.name)}" será apagado de vez. As listas que usam esse mercado ficam sem mercado; as compras do histórico continuam com o nome dele.`}
              yes="Sim, apagar o mercado"
              onYes={onDelete}
              onCancel={() => setConfirming(false)}
            />
          ) : (
            <Button variant="ghost" className="btn--ghost-danger" block onClick={() => setConfirming(true)}>
              Apagar mercado
            </Button>
          )}
        </form>
      )}
    </li>
  );
}
