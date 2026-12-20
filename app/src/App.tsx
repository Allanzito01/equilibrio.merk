import { useEffect, useRef } from 'react';
import { ListsProvider } from './components/ListsProvider';
import { LoadingScreen } from './components/LoadingScreen';
import { Redirect } from './components/Redirect';
import { decideAccess } from './lib/access';
import { useAuth } from './lib/auth-context';
import { useRouter } from './lib/navigation';
import { NotFoundPage } from './pages/NotFoundPage';
import { findRoute } from './routes';

export function App() {
  const { path } = useRouter();
  const { state } = useAuth();
  const route = findRoute(path);
  const decision = route ? decideAccess(route.access, path, state) : { kind: 'allow' as const };
  const firstRender = useRef(true);

  useEffect(() => {
    document.title = `${route?.title ?? 'Página não encontrada'} — equilibrio.merk`;
  }, [route]);

  // Ao trocar de tela, leva o foco para o conteúdo (leitores de tela anunciam a nova página).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    document.getElementById('conteudo')?.focus({ preventScroll: true });
  }, [path]);

  const content = renderContent();
  // Quem está logado tem as listas carregadas (e a fila offline) em qualquer tela.
  if (state.status === 'signed_in') {
    return (
      <ListsProvider
        key={state.profile.userId ?? state.profile.username}
        userId={state.profile.userId}
        username={state.profile.username}
      >
        {content}
      </ListsProvider>
    );
  }
  return content;

  function renderContent() {
    if (!route) return <NotFoundPage />;
    if (decision.kind === 'loading') return <LoadingScreen />;
    if (decision.kind === 'redirect') return <Redirect to={decision.to} />;
    const Page = route.component;
    return <Page />;
  }
}
