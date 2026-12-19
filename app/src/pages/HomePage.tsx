import { Alert } from '../components/Alert';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import { PageLayout } from '../components/PageLayout';
import { PATHS } from '../lib/access';
import { useAuth, useProfile } from '../lib/auth-context';
import { Link } from '../lib/router';

/** Início de quem está logado. As listas de compras chegam na Parte 2. */
export function HomePage() {
  const profile = useProfile();
  const { signOut } = useAuth();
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
        <Alert variant="info" title="Suas listas chegam em breve" live="off">
          <p>A parte das listas de compras está sendo construída. Por enquanto você já pode cuidar da sua conta.</p>
        </Alert>
        {profile.role === 'admin' && (
          <Link className="btn btn--primary btn--block" to={PATHS.admin}>
            Painel do administrador
          </Link>
        )}
        <Link className={`btn btn--block ${profile.role === 'admin' ? 'btn--secondary' : 'btn--primary'}`} to={PATHS.account}>
          Minha conta
        </Link>
        <Link className="btn btn--secondary btn--block" to={PATHS.contact}>
          Fale com o administrador
        </Link>
        <Button variant="ghost" block onClick={() => signOut()}>
          Sair
        </Button>
      </div>
    </PageLayout>
  );
}
