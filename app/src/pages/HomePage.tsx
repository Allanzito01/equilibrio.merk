import { useState, type FormEvent } from 'react';
import { Alert } from '../components/Alert';
import { InstallButton } from '../components/InstallButton';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { Header } from '../components/Header';
import { SignOutButton } from '../components/lists/SignOutButton';
import { SyncStatus } from '../components/lists/SyncStatus';
import { PageLayout } from '../components/PageLayout';
import { listPath, PATHS } from '../lib/access';
import { useProfile } from '../lib/auth-context';
import { formatBRL } from '../lib/format';
import { useListsState, useListsStore } from '../lib/lists/context';
import { cleanName, isolate, LIST_NAME_MAX, MAX_LISTS } from '../lib/lists/ops';
import { listItems, liveLists, summarize } from '../lib/lists/selectors';
import { newId } from '../lib/lists/store';
import { Link } from '../lib/router';
import { ListSettings } from './lists/ListSettings';

/** Início de quem está logado: Minhas listas + atalhos da conta. */
export function HomePage() {
  const profile = useProfile();
  return (
    <PageLayout
      header={
        <Header
          title="equilibrio.merk"
          actions={
            <Link className="app-header__action" to={PATHS.account}>
              Minha conta
            </Link>
          }
        />
      }
    >
      <div className="stack">
        <h2 className="page-title">Olá, {profile.username}!</h2>
        <SyncStatus />
        <MyLists />
        <div className="row home-links">
          <Link className="btn btn--secondary" to={PATHS.history}>
            Histórico de compras
          </Link>
          <Link className="btn btn--secondary" to={PATHS.trash}>
            Lixeira
          </Link>
          <Link className="btn btn--secondary" to={PATHS.markets}>
            Meus mercados
          </Link>
        </div>
        {profile.role === 'admin' && (
          <Link className="btn btn--primary btn--block" to={PATHS.admin}>
            Painel do administrador
          </Link>
        )}
        <Link className="btn btn--secondary btn--block" to={PATHS.account}>
          Minha conta
        </Link>
        <Link className="btn btn--secondary btn--block" to={PATHS.contact}>
          Fale com o administrador
        </Link>
        <InstallButton quiet />
        <SignOutButton />
      </div>
    </PageLayout>
  );
}

function MyLists() {
  const store = useListsStore();
  const { view, loadError } = useListsState();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const lists = view ? liveLists(view) : [];

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    setStatus(null);
    if (!cleanName(name)) {
      setError('Dê um nome para a lista, por exemplo "Compra do mês".');
      return;
    }
    const result = store.mutate([{ op: 'list.create', id: newId(), name: cleanName(name) }]);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setName('');
    setStatus(`Lista "${isolate(cleanName(name))}" criada.`);
  };

  const onDelete = (id: string, listName: string) => {
    const result = store.mutate([{ op: 'list.delete', id }]);
    setEditing(null);
    setStatus(result.ok ? `"${isolate(listName)}" foi para a lixeira. Dá para restaurar por 30 dias.` : result.message);
  };

  return (
    <section className="stack" aria-labelledby="minhas-listas">
      <div className="row row--between">
        <h2 className="section-title" id="minhas-listas">
          Minhas listas
        </h2>
        {view && (
          <span className="meta">
            {lists.length} de {MAX_LISTS}
          </span>
        )}
      </div>

      <form className="card stack-sm" onSubmit={onCreate} noValidate aria-label="Criar lista">
        <Field
          label="Nova lista"
          placeholder="Ex.: Compra do mês"
          value={name}
          maxLength={LIST_NAME_MAX * 2}
          onChange={(e) => setName(e.target.value)}
          error={error}
        />
        <Button type="submit" block>
          Criar lista
        </Button>
        <p className="meta form-status" role="status">
          {status ?? ''}
        </p>
      </form>


      {!view && !loadError && <p className="muted">Carregando suas listas…</p>}
      {!view && loadError && (
        <Alert variant="error">
          <p>{loadError}</p>
        </Alert>
      )}
      {view && lists.length === 0 && <p className="muted">Você ainda não tem listas. Crie a primeira acima.</p>}

      {view && lists.length > 0 && (
        <ul className="plain-list stack-sm" aria-label="Minhas listas">
          {lists.map((list) => {
            const sum = summarize(listItems(view, list.id));
            return (
              <li key={list.id} className="card list-card">
                <Link className="list-card__link" to={listPath(list.id)}>
                  <span className="list-card__name"><bdi>{list.name}</bdi></span>
                  <span className="meta">
                    {sum.itemCount === 1 ? '1 item' : `${sum.itemCount} itens`} · {sum.checkedCount} no carrinho
                    {list.limitCents !== null ? ` · limite ${formatBRL(list.limitCents)}` : ''}
                  </span>
                  <span className="list-card__total">Estimativa {formatBRL(sum.estimateCents)}</span>
                </Link>
                <Button
                  variant="ghost"
                  aria-expanded={editing === list.id}
                  aria-label={`Opções da lista ${list.name}`}
                  onClick={() => setEditing(editing === list.id ? null : list.id)}
                >
                  Opções
                </Button>
                {editing === list.id && (
                  <div className="stack-sm">
                    <ListSettings
                      list={list}
                      onDone={(message) => {
                        setEditing(null);
                        setStatus(message);
                      }}
                    />
                    <Button variant="ghost" className="btn--ghost-danger" block onClick={() => onDelete(list.id, list.name)}>
                      Apagar lista
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
