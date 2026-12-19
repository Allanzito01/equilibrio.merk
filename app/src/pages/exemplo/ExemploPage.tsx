import { Alert } from '../../components/Alert';
import { Header } from '../../components/Header';
import { PageLayout } from '../../components/PageLayout';
import { TotalFooter } from '../../components/TotalFooter';
import { Link } from '../../lib/router';
import { ExemploLista } from './ExemploLista';
import { ExemploLogin } from './ExemploLogin';
import { listTotal, SAMPLE_LIMIT_CENTS, SAMPLE_SUBLISTS } from './sample-data';

/** /exemplo — as duas telas de amostra empilhadas, para o dono aprovar o visual. */
export function ExemploPage() {
  // O total do exemplo soma todos os itens planejados da lista.
  const total = listTotal(SAMPLE_SUBLISTS);

  return (
    <PageLayout
      header={<Header title="Exemplo do visual" />}
      dock={<TotalFooter totalCents={total} limitCents={SAMPLE_LIMIT_CENTS} />}
    >
      <div className="stack">
        <Alert variant="info" title="Tela de demonstração">
          <p>Dados fictícios, só para aprovar cores, tamanhos e organização.</p>
        </Alert>

        <section className="demo-section" aria-labelledby="demo-login">
          <h2 className="demo-section__label" id="demo-login">
            1. Tela de entrada
          </h2>
          <div className="demo-frame">
            <ExemploLogin headingLevel={2} />
          </div>
          <p className="center">
            <Link to="/exemplo/login">Abrir só esta tela</Link>
          </p>
        </section>

        <section className="demo-section" aria-labelledby="demo-lista">
          <h2 className="demo-section__label" id="demo-lista">
            2. Lista de compras
          </h2>
          <ExemploLista />
          <p className="center">
            <Link to="/exemplo/lista">Abrir só esta tela</Link>
          </p>
        </section>
      </div>
    </PageLayout>
  );
}

export function ExemploLoginPage() {
  return (
    <PageLayout>
      <ExemploLogin />
    </PageLayout>
  );
}

export function ExemploListaPage() {
  return (
    <PageLayout
      header={<Header title="Compra do mês" backTo="/exemplo" />}
      dock={<TotalFooter totalCents={listTotal(SAMPLE_SUBLISTS)} limitCents={SAMPLE_LIMIT_CENTS} />}
    >
      <ExemploLista />
    </PageLayout>
  );
}
