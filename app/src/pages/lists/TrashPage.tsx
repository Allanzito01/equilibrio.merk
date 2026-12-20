import { useState } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Header } from '../../components/Header';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { PATHS } from '../../lib/access';
import type { ListOp } from '../../lib/api-types';
import { useListsState, useListsStore } from '../../lib/lists/context';
import { daysLeftInTrash, isolate, TRASH_DAYS } from '../../lib/lists/ops';
import { trashEntries, type TrashEntry } from '../../lib/lists/selectors';

const KIND_LABEL: Record<TrashEntry['kind'], string> = { list: 'Listas', section: 'Sublistas', item: 'Itens' };

function leftText(deletedAt: string): string {
  const days = daysLeftInTrash(deletedAt);
  if (days <= 0) return 'apagado de vez hoje';
  return days === 1 ? 'apagado de vez em 1 dia' : `apagado de vez em ${days} dias`;
}

/** /lixeira — restaurar o que foi apagado (30 dias) ou esvaziar de vez. */
export function TrashPage() {
  const store = useListsStore();
  const { view, loadError } = useListsState();
  const [status, setStatus] = useState('');
  const [confirming, setConfirming] = useState(false);
  const entries = view ? trashEntries(view) : [];

  const restore = (entry: TrashEntry) => {
    const op: ListOp = { op: `${entry.kind}.restore`, id: entry.id } as ListOp;
    const result = store.mutate([op]);
    setStatus(result.ok ? `"${isolate(entry.name)}" foi restaurado.` : result.message);
  };

  const empty = () => {
    const result = store.mutate([{ op: 'trash.empty' }]);
    setConfirming(false);
    setStatus(result.ok ? 'Lixeira esvaziada.' : result.message);
  };

  return (
    <PageLayout header={<Header title="Lixeira" backTo={PATHS.home} />}>
      <div className="stack">
        <SyncStatus />
        <p className="muted">O que você apaga fica aqui por {TRASH_DAYS} dias e depois é apagado de vez.</p>
        <p className="meta form-status" role="status">
          {status}
        </p>
        {!view && !loadError && <p className="muted">Carregando…</p>}
        {!view && loadError && (
          <Alert variant="error">
            <p>{loadError}</p>
          </Alert>
        )}
        {view && entries.length === 0 && <p className="muted">A lixeira está vazia.</p>}
        {(['list', 'section', 'item'] as const).map((kind) => {
          const group = entries.filter((e) => e.kind === kind);
          if (!group.length) return null;
          return (
            <section key={kind} className="stack-sm" aria-labelledby={`lixeira-${kind}`}>
              <h2 className="section-title" id={`lixeira-${kind}`}>
                {KIND_LABEL[kind]}
              </h2>
              <ul className="plain-list stack-sm" aria-label={KIND_LABEL[kind]}>
                {group.map((entry) => (
                  <li key={entry.id} className="card row row--between trash-item">
                    <div>
                      <p className="trash-item__name"><bdi>{entry.name}</bdi></p>
                      <p className="meta">
                        {entry.detail} · {leftText(entry.deletedAt)}
                      </p>
                    </div>
                    <Button variant="secondary" aria-label={`Restaurar ${entry.name}`} onClick={() => restore(entry)}>
                      Restaurar
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {entries.length > 0 &&
          (confirming ? (
            <ConfirmBox
              text="Tudo o que está na lixeira será apagado de vez. Não dá para desfazer."
              yes="Sim, esvaziar a lixeira"
              onYes={empty}
              onCancel={() => setConfirming(false)}
            />
          ) : (
            <Button variant="ghost" className="btn--ghost-danger" block onClick={() => setConfirming(true)}>
              Esvaziar lixeira
            </Button>
          ))}
      </div>
    </PageLayout>
  );
}
