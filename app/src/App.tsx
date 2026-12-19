import { useRouter } from './lib/navigation';
import { NotFoundPage } from './pages/NotFoundPage';
import { ROUTES } from './routes';

export function App() {
  const { path } = useRouter();
  const Page = ROUTES[path] ?? NotFoundPage;
  return <Page />;
}
