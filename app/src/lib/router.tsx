import { useCallback, useEffect, useMemo, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react';
import { isSafeInternalPath, normalizePath, RouterContext, useRouter } from './navigation';

/*
 * Roteador mínimo (History API), sem dependências.
 * Motivo: o react-router 6 tem alertas de segurança "high" sem correção na v6, e as telas
 * da Parte 1 só precisam de caminhos fixos. Utilitários e hook ficam em ./navigation.
 */

export function RouterProvider({ children }: { children: ReactNode }) {
  const [path, setPath] = useState(() => normalizePath(window.location.pathname));
  const [search, setSearch] = useState(() => window.location.search);

  useEffect(() => {
    const onPop = () => {
      setPath(normalizePath(window.location.pathname));
      setSearch(window.location.search);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate = useCallback((to: string, options?: { replace?: boolean }) => {
    if (!isSafeInternalPath(to)) {
      console.warn('Navegação recusada: caminho não interno.');
      return;
    }
    if (options?.replace) window.history.replaceState(null, '', to);
    else window.history.pushState(null, '', to);
    const url = new URL(to, window.location.origin);
    setPath(normalizePath(url.pathname));
    setSearch(url.search);
    window.scrollTo(0, 0);
  }, []);

  const value = useMemo(() => ({ path, search, navigate }), [path, search, navigate]);
  return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & { to: string };

/** Link interno: navega sem recarregar a página; mantém o comportamento de abrir em nova aba. */
export function Link({ to, onClick, children, ...rest }: LinkProps) {
  const { navigate } = useRouter();
  const safe = isSafeInternalPath(to) ? to : '/';
  const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    navigate(safe);
  };
  return (
    <a href={safe} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
