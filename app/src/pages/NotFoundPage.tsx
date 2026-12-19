import { Header } from '../components/Header';
import { PageLayout } from '../components/PageLayout';
import { Link } from '../lib/router';

export function NotFoundPage() {
  return (
    <PageLayout header={<Header title="Página não encontrada" />}>
      <div className="stack">
        <p>Não encontramos esta página.</p>
        <Link className="btn btn--secondary btn--block" to="/">
          Ir para o início
        </Link>
      </div>
    </PageLayout>
  );
}
