import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { ROUTES } from './routes';
import { RouterProvider } from './lib/router';
import { APP_VERSION } from './lib/version';
import { rootVersion } from './test/paths';


function renderAt(path: string) {
  window.history.replaceState(null, '', path);
  return render(
    <RouterProvider>
      <App />
    </RouterProvider>,
  );
}

describe('versão do sistema', () => {
  it('a versão injetada no build é a do package.json da raiz', () => {
    expect(APP_VERSION).toBe(rootVersion);
  });

  it.each(Object.keys(ROUTES).concat('/rota-inexistente'))('rodapé de %s mostra "V <versão da raiz>"', (path) => {
    renderAt(path);
    expect(screen.getByRole('contentinfo')).toHaveTextContent(`V ${rootVersion}`);
  });
});

describe('rotas', () => {
  it('/exemplo mostra o login e a lista fictícia com o total', () => {
    renderAt('/exemplo');
    expect(screen.getByRole('button', { name: 'Entrar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Registre-se' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Limpeza' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Padaria' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Total da compra' })).toHaveTextContent(
      'Total R$ 247,00Limite R$ 300,0082% do limite — perto do limite',
    );
  });

  it('rota desconhecida mostra a página 404', () => {
    renderAt('/nao-existe');
    expect(screen.getByRole('heading', { name: 'Página não encontrada' })).toBeInTheDocument();
  });
});
