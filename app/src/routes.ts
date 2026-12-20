import type { ComponentType } from 'react';
import { COMPARE_PATTERN, PATHS, type Access } from './lib/access';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/admin/AdminPage';
import { ChangePasswordPage } from './pages/auth/ChangePasswordPage';
import { LoginPage } from './pages/auth/LoginPage';
import { PendingPage } from './pages/auth/PendingPage';
import { RegisterPage } from './pages/auth/RegisterPage';
import { ContactPage } from './pages/ContactPage';
import { ExemploListaPage, ExemploLoginPage, ExemploPage } from './pages/exemplo/ExemploPage';
import { HomePage } from './pages/HomePage';
import { PrivacyPage, TermsPage } from './pages/LegalPage';
import { HistoryPage, PurchasePage } from './pages/lists/HistoryPage';
import { ComparePage } from './pages/lists/ComparePage';
import { ListPage } from './pages/lists/ListPage';
import { MarketsPage } from './pages/lists/MarketsPage';
import { SharedListPage } from './pages/shared/SharedListPage';
import { SHARED_PATH } from './lib/share/session';
import { TrashPage } from './pages/lists/TrashPage';

export interface RouteDef {
  component: ComponentType;
  access: Access;
  /** Título da aba do navegador. */
  title: string;
}

/** Tabela de rotas (Partes 1 e 2). A guarda de acesso fica em lib/access.ts. */
export const ROUTES: Record<string, RouteDef> = {
  [PATHS.home]: { component: HomePage, access: 'user', title: 'Início' },
  [PATHS.list]: { component: ListPage, access: 'user', title: 'Lista' },
  [PATHS.trash]: { component: TrashPage, access: 'user', title: 'Lixeira' },
  [PATHS.history]: { component: HistoryPage, access: 'user', title: 'Histórico de compras' },
  [PATHS.purchase]: { component: PurchasePage, access: 'user', title: 'Compra' },
  [PATHS.markets]: { component: MarketsPage, access: 'user', title: 'Meus mercados' },
  [PATHS.login]: { component: LoginPage, access: 'guest', title: 'Entrar' },
  [PATHS.register]: { component: RegisterPage, access: 'guest', title: 'Criar conta' },
  [PATHS.pending]: { component: PendingPage, access: 'guest', title: 'Aguardando aprovação' },
  [PATHS.changePassword]: { component: ChangePasswordPage, access: 'user', title: 'Trocar senha' },
  [PATHS.account]: { component: AccountPage, access: 'user', title: 'Minha conta' },
  [PATHS.admin]: { component: AdminPage, access: 'admin', title: 'Painel do administrador' },
  [PATHS.contact]: { component: ContactPage, access: 'public', title: 'Fale com o administrador' },
  // Parte 4: quem recebe o link (sem login). O código vem no fragmento #c= e sai da barra.
  [SHARED_PATH]: { component: SharedListPage, access: 'public', title: 'Lista compartilhada' },
  [PATHS.terms]: { component: TermsPage, access: 'public', title: 'Termos de Uso' },
  [PATHS.privacy]: { component: PrivacyPage, access: 'public', title: 'Política de Privacidade' },
  '/exemplo': { component: ExemploPage, access: 'public', title: 'Exemplo do visual' },
  '/exemplo/login': { component: ExemploLoginPage, access: 'public', title: 'Exemplo — entrada' },
  '/exemplo/lista': { component: ExemploListaPage, access: 'public', title: 'Exemplo — lista' },
};

/** Rotas com parte variável no caminho (Parte 3). A página lê o id do caminho. */
export const PATTERN_ROUTES: { pattern: RegExp; route: RouteDef }[] = [
  { pattern: COMPARE_PATTERN, route: { component: ComparePage, access: 'user', title: 'Comparar mercados' } },
];

/** Rota do caminho: fixa ou, se não houver, uma das com parte variável. */
export function findRoute(path: string): RouteDef | undefined {
  return ROUTES[path] ?? PATTERN_ROUTES.find((r) => r.pattern.test(path))?.route;
}
