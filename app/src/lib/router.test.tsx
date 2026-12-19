import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { isSafeInternalPath, useRouter } from './navigation';
import { Link, RouterProvider } from './router';

describe('isSafeInternalPath', () => {
  it.each(['/', '/exemplo', '/a/b?x=1'])('aceita %s', (p) => expect(isSafeInternalPath(p)).toBe(true));
  it.each(['//evil.com', 'https://evil.com', '/\\evil.com', 'javascript:alert(1)', '/a\tb', 'exemplo'])(
    'recusa %s',
    (p) => expect(isSafeInternalPath(p)).toBe(false),
  );
});

function Where() {
  const { path } = useRouter();
  return <p data-testid="path">{path}</p>;
}

describe('Link', () => {
  it('navega sem recarregar a página', async () => {
    window.history.replaceState(null, '', '/');
    render(
      <RouterProvider>
        <Link to="/exemplo">Ir</Link>
        <Where />
      </RouterProvider>,
    );
    await userEvent.click(screen.getByRole('link', { name: 'Ir' }));
    expect(screen.getByTestId('path')).toHaveTextContent('/exemplo');
    expect(window.location.pathname).toBe('/exemplo');
  });

  it('troca destino inseguro por "/"', () => {
    render(
      <RouterProvider>
        <Link to="//evil.com">X</Link>
      </RouterProvider>,
    );
    expect(screen.getByRole('link', { name: 'X' })).toHaveAttribute('href', '/');
  });
});
