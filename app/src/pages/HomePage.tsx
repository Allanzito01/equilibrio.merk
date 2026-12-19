import { Alert } from '../components/Alert';
import { Header } from '../components/Header';
import { PageLayout } from '../components/PageLayout';
import { Link } from '../lib/router';

/** Página inicial provisória (as telas reais chegam no card P1 · App). */
export function HomePage() {
  return (
    <PageLayout header={<Header title="equilibrio.merk" />}>
      <div className="stack">
        <Alert variant="info" title="Em construção">
          <p>O aplicativo está sendo montado. Por enquanto você pode ver o exemplo do visual.</p>
        </Alert>
        <Link className="btn btn--primary btn--block" to="/exemplo">
          Ver exemplo do visual
        </Link>
      </div>
    </PageLayout>
  );
}
