import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PATHS } from '../lib/access';
import { api } from '../lib/api';
import type { AdminMessage, AdminUser, AuditEntry } from '../lib/api-types';
import { ADMIN, ANA, renderApp } from '../test/render';

describe('Minha conta', () => {
  it('baixar meus dados gera um arquivo .json no aparelho', async () => {
    const data = { format: 'equilibrio.merk/export', version: 1, exportedAt: '2026-12-19T10:00:00Z', account: { username: 'ana' } };
    vi.spyOn(api.account, 'exportMyData').mockResolvedValue({ ok: true, data });
    const createUrl = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createUrl, revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderApp(PATHS.account, { profile: ANA });
    await userEvent.click(await screen.findByRole('button', { name: 'Baixar meus dados' }));
    expect(await screen.findByText(/Arquivo baixado/)).toBeInTheDocument();
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toMatch(/^equilibrio-merk-meus-dados-\d{4}-\d{2}-\d{2}\.json$/);
  });

  it('excluir conta exige senha e confirmação; depois sai com aviso', async () => {
    const del = vi.spyOn(api.account, 'deleteAccount').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.account, { profile: ANA });
    await userEvent.click(await screen.findByRole('button', { name: 'Quero excluir minha conta' }));
    const submit = screen.getByRole('button', { name: 'Excluir minha conta para sempre' });
    await userEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Digite a sua senha para confirmar.');
    await userEvent.type(screen.getByLabelText('Sua senha'), 'minha-senha-1');
    await userEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Marque a caixa');
    expect(del).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('checkbox', { name: /não pode ser desfeita/ }));
    await userEvent.click(submit);
    expect(del).toHaveBeenCalledWith('minha-senha-1');
    expect(await screen.findByText('Sua conta foi excluída e os seus dados foram apagados.')).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.login);
  });

  it('admin não vê a exclusão de conta', async () => {
    renderApp(PATHS.account, { profile: ADMIN });
    expect(await screen.findByText(/só pelo script de administração/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Quero excluir minha conta' })).toBeNull();
  });

  it('conta desativada no meio do uso: a ação desconecta', async () => {
    vi.spyOn(api.account, 'exportMyData').mockResolvedValue({ ok: false, error: { code: 'account_disabled', message: '' } });
    renderApp(PATHS.account, { profile: ANA });
    await userEvent.click(await screen.findByRole('button', { name: 'Baixar meus dados' }));
    expect(await screen.findByText('Sua conta está desativada. Fale com o administrador.')).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.login);
  });
});

const users: AdminUser[] = [
  { id: 'u1', username: 'zeca', role: 'user', status: 'active', disabledReason: null, createdAt: '2026-12-01T12:00:00Z', lastSeenAt: '2026-12-18T20:10:00Z' },
  { id: 'u2', username: 'admin', role: 'admin', status: 'active', disabledReason: null, createdAt: '2026-11-30T09:00:00Z', lastSeenAt: null },
  { id: 'u3', username: 'bia', role: 'user', status: 'pending', disabledReason: null, createdAt: '2026-12-18T15:00:00Z', lastSeenAt: null },
  { id: 'u4', username: 'caio', role: 'user', status: 'disabled', disabledReason: 'inactivity', createdAt: '2026-08-01T10:00:00Z', lastSeenAt: '2026-09-01T10:00:00Z' },
];
const audit: AuditEntry[] = [
  { id: '9', event: 'login_fail', actorId: null, targetId: 'u2', createdAt: '2026-12-19T07:58:00Z', actorUsername: null, targetUsername: 'admin', targetIsAdmin: true, ipTag: 'a1b2c3d4' },
  { id: '8', event: 'login_ok', actorId: 'u1', targetId: 'u1', createdAt: '2026-12-18T20:10:00Z', actorUsername: 'zeca', targetUsername: 'zeca', targetIsAdmin: false, ipTag: '5a6b7c8d' },
];
const messages: AdminMessage[] = [
  { id: 'm1', nickname: null, senderUsername: 'zeca', message: 'Como troco minha senha?', status: 'open', reply: null, repliedAt: null, createdAt: '2026-12-18T16:00:00Z' },
];

function mockAdmin() {
  vi.spyOn(api.admin, 'listUsers').mockResolvedValue({ ok: true, data: users });
  vi.spyOn(api.admin, 'audit').mockResolvedValue({ ok: true, data: audit });
  vi.spyOn(api.admin, 'messages').mockResolvedValue({ ok: true, data: messages });
}

describe('Painel do administrador', () => {
  it('lista usuários (pendentes primeiro) com status e último acesso — sem listas', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    const list = await screen.findByRole('list', { name: 'Usuários' });
    const names = within(list).getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent);
    expect(names).toEqual(['bia', 'admin', 'zeca', 'caio']);
    expect(within(list).getByText('Aguardando aprovação')).toBeInTheDocument();
    expect(within(list).getByText('Desativada (sem uso)')).toBeInTheDocument();
    expect(list).toHaveTextContent('Último acesso: nunca');
    expect(screen.getByRole('tab', { name: /Usuários/ })).toHaveTextContent('1');
  });

  it('ativar chama a API e recarrega', async () => {
    mockAdmin();
    const activate = vi.spyOn(api.admin, 'activate').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Ativar bia' }));
    expect(activate).toHaveBeenCalledWith('u3');
    expect(await screen.findByText('A conta "bia" foi ativada.')).toBeInTheDocument();
  });

  it('desativar pede confirmação', async () => {
    mockAdmin();
    const deactivate = vi.spyOn(api.admin, 'deactivate').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Desativar zeca' }));
    expect(deactivate).not.toHaveBeenCalled();
    expect(screen.getByText(/sai na hora de todos os aparelhos/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sim, desativar' }));
    expect(deactivate).toHaveBeenCalledWith('u1');
  });

  it('senha provisória aparece uma vez, com copiar, e some ao confirmar', async () => {
    mockAdmin();
    vi.spyOn(api.admin, 'tempPassword').mockResolvedValue({ ok: true, data: { tempPassword: 'Prov-XYZ-987' } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Gerar senha provisória para zeca' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, gerar senha' }));
    expect(await screen.findByText('Prov-XYZ-987')).toBeInTheDocument();
    expect(screen.getByText(/não será mostrada de novo/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Copiar senha' }));
    expect(writeText).toHaveBeenCalledWith('Prov-XYZ-987');
    await userEvent.click(screen.getByRole('button', { name: 'Pronto, já anotei' }));
    expect(screen.queryByText('Prov-XYZ-987')).toBeNull();
  });

  it('contas de administrador não têm ações', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    await screen.findByRole('list', { name: 'Usuários' });
    expect(screen.queryByRole('button', { name: /admin$/ })).toBeNull();
    expect(screen.getByText('Contas de administrador só são gerenciadas pelo script.')).toBeInTheDocument();
  });

  it('QA-05 · recusar cadastro pendente pede confirmação e chama delete_user', async () => {
    mockAdmin();
    const del = vi.spyOn(api.admin, 'deleteUser').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Recusar cadastro de bia' }));
    const box = screen.getByRole('group', { name: 'Confirmação' });
    expect(box).toHaveTextContent('apagados de vez');
    expect(box).toHaveTextContent('Não dá para desfazer.');
    expect(del).not.toHaveBeenCalled();
    await userEvent.click(within(box).getByRole('button', { name: 'Cancelar' }));
    expect(del).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Recusar cadastro de bia' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, recusar e apagar' }));
    expect(del).toHaveBeenCalledWith('u3');
    expect(await screen.findByText('O cadastro de "bia" foi recusado e apagado.')).toBeInTheDocument();
  });

  it('QA-05 · excluir conta (ativa ou desativada) com confirmação; admin não tem o botão', async () => {
    mockAdmin();
    const del = vi.spyOn(api.admin, 'deleteUser').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.admin, { profile: ADMIN });
    expect(await screen.findByRole('button', { name: 'Excluir conta de caio' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /de admin$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Excluir conta de bia' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Excluir conta de zeca' }));
    expect(screen.getByRole('group', { name: 'Confirmação' })).toHaveTextContent('Excluir a conta "zeca"?');
    await userEvent.click(screen.getByRole('button', { name: 'Sim, excluir para sempre' }));
    expect(del).toHaveBeenCalledWith('u1');
    expect(await screen.findByText('A conta "zeca" foi excluída e os dados dela foram apagados.')).toBeInTheDocument();
  });

  it('QA-05 · erro do servidor ao excluir aparece em texto simples', async () => {
    mockAdmin();
    vi.spyOn(api.admin, 'deleteUser').mockResolvedValue({ ok: false, error: { code: 'forbidden', message: 'Contas de administrador só são gerenciadas pelo script.' } });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir conta de zeca' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, excluir para sempre' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Contas de administrador só são gerenciadas pelo script.');
  });

  it('histórico de segurança destaca falhas na conta admin', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    const tab = await screen.findByRole('tab', { name: /Segurança/ });
    await waitFor(() => expect(tab).toHaveTextContent('1'));
    await userEvent.click(tab);
    expect(await screen.findByText('Atenção: tentativas na conta de administrador')).toBeInTheDocument();
    const list = screen.getByRole('list', { name: 'Histórico de segurança' });
    const first = within(list).getAllByRole('listitem')[0] as HTMLElement;
    expect(first).toHaveClass('audit-item--alert');
    expect(first).toHaveTextContent('Tentativa de entrada com senha errada');
    expect(first).toHaveTextContent('Conta admin');
  });

  it('mensagens: responde pelo painel', async () => {
    mockAdmin();
    const reply = vi.spyOn(api.admin, 'replyMessage').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('tab', { name: /Mensagens/ }));
    expect(await screen.findByText('Como troco minha senha?')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Sua resposta'), 'Em Minha conta > Trocar senha.');
    await userEvent.click(screen.getByRole('button', { name: 'Enviar resposta' }));
    expect(reply).toHaveBeenCalledWith('m1', 'Em Minha conta > Trocar senha.');
  });

  it('abas funcionam com as setas do teclado', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    const first = await screen.findByRole('tab', { name: /Usuários/ });
    first.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: /Segurança/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /Segurança/ })).toHaveFocus();
  });
});

describe('Fale com o administrador', () => {
  it('sem login: apelido opcional, mensagem e honeypot vazio', async () => {
    const send = vi.spyOn(api.contact, 'send').mockResolvedValue({ ok: true, data: null });
    renderApp(PATHS.contact);
    await userEvent.type(await screen.findByLabelText('Apelido (opcional)', { exact: false }), 'Visitante');
    await userEvent.type(screen.getByRole('textbox', { name: 'Mensagem' }), 'Quando aprovam meu cadastro?');
    expect(screen.getByText('28 de 2000 caracteres')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }));
    expect(send).toHaveBeenCalledWith({ nickname: 'Visitante', message: 'Quando aprovam meu cadastro?', website: '' });
    expect(await screen.findByText('Mensagem enviada')).toBeInTheDocument();
  });

  it('mensagem vazia não é enviada', async () => {
    const send = vi.spyOn(api.contact, 'send');
    renderApp(PATHS.contact);
    await userEvent.click(await screen.findByRole('button', { name: 'Enviar mensagem' }));
    expect(screen.getByText('Escreva a sua mensagem.')).toBeInTheDocument();
    expect(send).not.toHaveBeenCalled();
  });

  it('logado: mostra minhas mensagens e as respostas', async () => {
    vi.spyOn(api.contact, 'myMessages').mockResolvedValue({
      ok: true,
      data: [{ id: 'm1', nickname: null, message: 'Oi!', status: 'answered', reply: 'Olá, tudo certo.', repliedAt: '2026-12-19T09:00:00Z', createdAt: '2026-12-19T08:00:00Z' }],
    });
    renderApp(PATHS.contact, { profile: ANA });
    expect(await screen.findByText('Olá, tudo certo.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Apelido (opcional)', { exact: false })).toBeNull();
  });
});

describe('Aviso de cookies e páginas legais', () => {
  it('aviso aparece até tocar em "Entendi" e não volta', async () => {
    const { unmount } = renderApp(PATHS.terms, { showCookies: true });
    const notice = await screen.findByRole('region', { name: 'Aviso de cookies' });
    expect(notice).toHaveTextContent('Não usamos rastreadores nem publicidade.');
    expect(within(notice).getByRole('link', { name: 'Política de Privacidade' })).toHaveAttribute('href', '/politica');
    await userEvent.click(within(notice).getByRole('button', { name: 'Entendi' }));
    expect(screen.queryByRole('region', { name: 'Aviso de cookies' })).toBeNull();
    unmount();
    renderApp(PATHS.terms, { showCookies: true });
    await screen.findByRole('heading', { name: 'Termos de Uso', level: 1 });
    expect(screen.queryByRole('region', { name: 'Aviso de cookies' })).toBeNull();
  });

  it('Termos e Política renderizam o texto do repositório, sem notas internas', async () => {
    renderApp(PATHS.terms);
    expect(await screen.findByRole('heading', { name: '1. O sistema é gratuito' })).toBeInTheDocument();
    expect(screen.queryByText(/NOTA PARA O DONO/)).toBeNull();
    renderApp(PATHS.privacy);
    expect(await screen.findAllByRole('table')).not.toHaveLength(0);
  });
});
