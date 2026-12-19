import type { ComponentType } from 'react';
import { HomePage } from './pages/HomePage';
import { ExemploListaPage, ExemploLoginPage, ExemploPage } from './pages/exemplo/ExemploPage';

/** Tabela de rotas. As telas da Parte 1 (login, cadastro, admin…) entram aqui no card P1 · App. */
export const ROUTES: Record<string, ComponentType> = {
  '/': HomePage,
  '/exemplo': ExemploPage,
  '/exemplo/login': ExemploLoginPage,
  '/exemplo/lista': ExemploListaPage,
};
