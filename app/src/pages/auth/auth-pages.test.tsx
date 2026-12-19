import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PATHS } from '../../lib/access';
import { api } from '../../lib/api';
import type { ApiErrorCode } from '../../lib/api-types';
import { ANA, loginOk, renderApp } from '../../test/render';

const fail = (code: ApiErrorCode, message = '') => ({ ok: false as const, error: { code, message } });

describe('Entrar', () => {
  it('login certo leva ao início', async () => {
    vi.spyOn(api, 'login').mockResolvedValue(loginOk(ANA));
    renderApp(PATHS.login);
    await userEvent.type(await screen.findByLabelText('Usuário'), '  Ana ');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-correta-1');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Olá, ana!' })).toBeInTheDocument();
    expect(api.login).toHaveBeenCalledWith({ username: 'ana', password: 'senha-correta-1' });
  });

  it('senha provisória leva direto para a troca', async () => {
    vi.spyOn(api, 'login').mockResolvedValue(loginOk({ ...ANA, mustChangePassword: true }));
    renderApp(PATHS.login);
    await userEvent.type(await screen.findByLabelText('Usuário'), 'ana');
    await userEvent.type(screen.getByLabelText('Senha'), 'Provisoria-123');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('heading', { name: 'Criar senha nova' })).toBeInTheDocument();
  });

  it('erro mostra mensagem simples e limpa a senha', async () => {
    vi.spyOn(api, 'login').mockResolvedValue(fail('invalid_credentials', 'Usuário ou senha incorretos.'));
    renderApp(PATHS.login);
    await userEvent.type(await screen.findByLabelText('Usuário'), 'ana');
    await userEvent.type(screen.getByLabelText('Senha'), 'errada-123456');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Usuário ou senha incorretos.');
    expect(screen.getByLabelText('Senha')).toHaveValue('');
  });

  it('bloqueio por tentativas explica a espera', async () => {
    vi.spyOn(api, 'login').mockResolvedValue(fail('locked'));
    renderApp(PATHS.login);
    await userEvent.type(await screen.findByLabelText('Usuário'), 'ana');
    await userEvent.type(screen.getByLabelText('Senha'), 'errada-123456');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('espere 15 minutos');
  });

  it('cadastro pendente vai para "Aguardando aprovação"', async () => {
    vi.spyOn(api, 'login').mockResolvedValue(fail('pending_approval'));
    renderApp(PATHS.login);
    await userEvent.type(await screen.findByLabelText('Usuário'), 'novo');
    await userEvent.type(screen.getByLabelText('Senha'), 'senha-qualquer-1');
    await userEvent.click(screen.getByRole('button', { name: 'Entrar' }));
    expect(await screen.findByText('Cadastro aguardando aprovação')).toBeInTheDocument();
    expect(window.location.pathname).toBe(PATHS.pending);
  });

  it('campos vazios não chamam o servidor', async () => {
    const login = vi.spyOn(api, 'login');
    renderApp(PATHS.login);
    await userEvent.click(await screen.findByRole('button', { name: 'Entrar' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Preencha o usuário e a senha.');
    expect(login).not.toHaveBeenCalled();
  });

  it('tem "Registre-se", "Fale com o administrador" e links legais', async () => {
    renderApp(PATHS.login);
    expect(await screen.findByRole('link', { name: 'Registre-se' })).toHaveAttribute('href', PATHS.register);
    expect(screen.getByRole('link', { name: 'Fale com o administrador' })).toHaveAttribute('href', PATHS.contact);
    expect(screen.getByRole('link', { name: 'Termos de uso' })).toHaveAttribute('href', PATHS.terms);
  });
});

describe('Registre-se', () => {
  async function fill({
    username = 'joao.silva',
    password = 'uma-senha-boa',
    confirm,
    boxes = true,
  }: { username?: string; password?: string; confirm?: string; boxes?: boolean } = {}) {
    await userEvent.type(await screen.findByLabelText('Nome de usuário', { exact: false }), username);
    await userEvent.type(screen.getByLabelText('Senha'), password);
    await userEvent.type(screen.getByLabelText('Repita a senha'), confirm ?? password);
    if (boxes) for (const box of screen.getAllByRole('checkbox')) await userEvent.click(box);
  }

  it('mostra o aviso 18+ e as 3 caixas desmarcadas', async () => {
    renderApp(PATHS.register);
    expect(await screen.findByText('Atenção: somente para maiores de 18 anos.')).toBeInTheDocument();
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(3);
    boxes.forEach((b) => expect(b).not.toBeChecked());
    expect(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' })).toBeInTheDocument();
  });

  it('honeypot existe, mas fica escondido do leitor de tela e do teclado', async () => {
    const { container } = renderApp(PATHS.register);
    await screen.findByRole('button', { name: 'Criar conta' });
    const hp = container.querySelector('input[name="website"]');
    expect(hp).toHaveAttribute('tabindex', '-1');
    expect(hp?.closest('[aria-hidden="true"]')).not.toBeNull();
    // role queries respeitam aria-hidden, como um leitor de tela
    expect(screen.queryByRole('textbox', { name: /Não preencha/ })).toBeNull();
  });

  it('links dos Termos/Política abrem em nova aba (não perde o que foi digitado)', async () => {
    renderApp(PATHS.register);
    const termos = await screen.findByRole('link', { name: /Termos de Uso/ });
    expect(termos).toHaveAttribute('href', '/termos');
    expect(termos).toHaveAttribute('target', '_blank');
  });

  it('valida tudo antes de enviar', async () => {
    const register = vi.spyOn(api, 'register');
    renderApp(PATHS.register);
    await fill({ username: '.ana', password: 'curta', confirm: 'outra', boxes: false });
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    expect(screen.getByText(/ponto não pode ficar no início/)).toBeInTheDocument();
    expect(screen.getByText('A senha deve ter pelo menos 10 caracteres.')).toBeInTheDocument();
    expect(screen.getByText('As senhas não são iguais.')).toBeInTheDocument();
    expect(screen.getByText('Marque as três caixas para concluir o cadastro.')).toBeInTheDocument();
    expect(register).not.toHaveBeenCalled();
  });

  it('envia exatamente o contrato e vai para "Aguardando aprovação"', async () => {
    const register = vi.spyOn(api, 'register').mockResolvedValue({ ok: true, data: { status: 'pending' } });
    renderApp(PATHS.register);
    await fill({ username: 'Joao.Silva' });
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    await waitFor(() => expect(window.location.pathname).toBe(PATHS.pending));
    expect(register).toHaveBeenCalledWith({
      username: 'joao.silva',
      password: 'uma-senha-boa',
      confirmAge: true,
      confirmResponsibility: true,
      acceptTerms: true,
      termsVersion: '1.1',
      website: '',
    });
  });

  it('usuário já usado aparece no campo', async () => {
    vi.spyOn(api, 'register').mockResolvedValue(fail('username_taken', 'Esse nome de usuário já está em uso. Escolha outro.'));
    renderApp(PATHS.register);
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    expect(await screen.findByLabelText('Nome de usuário', { exact: false })).toHaveAccessibleDescription(/já está em uso/);
  });

  it('senha comum recusada pelo servidor aparece no campo de senha', async () => {
    vi.spyOn(api, 'register').mockResolvedValue(fail('weak_password', 'Essa senha é muito comum. Escolha outra.'));
    renderApp(PATHS.register);
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
    expect(await screen.findByText('Essa senha é muito comum. Escolha outra.')).toBeInTheDocument();
  });
});

describe('Troca de senha', () => {
  it('obrigatória: explica, troca e libera o app', async () => {
    const change = vi.spyOn(api.account, 'changePassword').mockResolvedValue({ ok: true, data: null });
    const { backend } = renderApp(PATHS.changePassword, { profile: { ...ANA, mustChangePassword: true } });
    expect(await screen.findByText(/entrou com uma senha provisória/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Senha provisória'), 'Prov-abc-123');
    await userEvent.type(screen.getByLabelText('Senha nova'), 'minha-senha-nova');
    await userEvent.type(screen.getByLabelText('Repita a senha nova'), 'minha-senha-nova');
    backend.profile = ANA; // servidor limpou must_change_password
    await userEvent.click(screen.getByRole('button', { name: 'Salvar senha nova' }));
    expect(change).toHaveBeenCalledWith('Prov-abc-123', 'minha-senha-nova');
    expect(await screen.findByRole('heading', { name: 'Olá, ana!' })).toBeInTheDocument();
  });

  it('senha atual errada aparece no campo', async () => {
    vi.spyOn(api.account, 'changePassword').mockResolvedValue(fail('invalid_credentials'));
    renderApp(PATHS.changePassword, { profile: ANA });
    await userEvent.type(await screen.findByLabelText('Senha atual'), 'errada-1234');
    await userEvent.type(screen.getByLabelText('Senha nova'), 'minha-senha-nova');
    await userEvent.type(screen.getByLabelText('Repita a senha nova'), 'minha-senha-nova');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar senha nova' }));
    expect(await screen.findByText('A senha atual não confere.')).toBeInTheDocument();
  });

  it('admin precisa de 14 caracteres', async () => {
    const change = vi.spyOn(api.account, 'changePassword');
    renderApp(PATHS.changePassword, { profile: { ...ANA, role: 'admin' } });
    await userEvent.type(await screen.findByLabelText('Senha atual'), 'atual-12345678');
    await userEvent.type(screen.getByLabelText('Senha nova'), 'curta-12345');
    await userEvent.type(screen.getByLabelText('Repita a senha nova'), 'curta-12345');
    await userEvent.click(screen.getByRole('button', { name: 'Salvar senha nova' }));
    expect(screen.getByText('A senha deve ter pelo menos 14 caracteres.')).toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });
});
