import { Alert } from '../../components/Alert';
import { BrandBlock } from '../../components/BrandBlock';
import { PageLayout } from '../../components/PageLayout';
import { PATHS } from '../../lib/access';
import { Link } from '../../lib/router';

export function PendingPage() {
  return (
    <PageLayout>
      <div className="login">
        <BrandBlock />
        <Alert variant="success" title="Cadastro aguardando aprovação">
          <p>Recebemos o seu cadastro. Agora o administrador precisa aprovar a sua conta.</p>
          <p>Isso pode levar um tempo. Tente entrar mais tarde com o seu usuário e senha.</p>
        </Alert>
        <Link className="btn btn--primary btn--block" to={PATHS.login}>
          Voltar para a entrada
        </Link>
        <p className="center">
          Dúvidas? <Link to={PATHS.contact}>Fale com o administrador</Link>
        </p>
      </div>
    </PageLayout>
  );
}
