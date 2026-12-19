import { Header } from '../components/Header';
import { Markdown } from '../components/Markdown';
import { PageLayout } from '../components/PageLayout';
import { PATHS } from '../lib/access';
import { useAuth } from '../lib/auth-context';
import { LEGAL_DOCS, legalBody, type LegalDocId } from '../lib/legal';

/** Termos e Política: texto de docs/legal/*.md, renderizado sem HTML cru. */
export function LegalPage({ doc }: { doc: LegalDocId }) {
  const { state } = useAuth();
  const back = state.status === 'signed_in' ? PATHS.home : PATHS.login;
  return (
    <PageLayout header={<Header title={LEGAL_DOCS[doc].title} backTo={back} />}>
      <article>
        <Markdown source={legalBody(doc)} />
      </article>
    </PageLayout>
  );
}

export function TermsPage() {
  return <LegalPage doc="termos" />;
}

export function PrivacyPage() {
  return <LegalPage doc="politica" />;
}
