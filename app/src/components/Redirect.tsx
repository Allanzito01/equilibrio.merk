import { useEffect } from 'react';
import { useRouter } from '../lib/navigation';

/** Troca a rota atual (sem criar histórico). */
export function Redirect({ to }: { to: string }) {
  const { navigate } = useRouter();
  useEffect(() => {
    navigate(to, { replace: true });
  }, [navigate, to]);
  return null;
}
