import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MockModeNotice } from './components/MockModeNotice';
import { PATHS } from './lib/access';
import { api } from './lib/api';
import type { AuditEntry } from './lib/api-types';
import { loadDb, saveDb } from './lib/mock-store';
import { isAdminAlert, isSampleEntry } from './pages/admin/labels';
import { ADMIN, renderApp } from './test/render';

// Modo simulado (VITE_API_MOCK=true, só dev/E2E): registros de exemplo e botão "Zerar dados de teste".

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const failOnAdmin = (extra: object = {}): AuditEntry =>
  ({ id: '9', event: 'login_fail', actorId: null, targetId: 'a', createdAt: '2026-12-19T07:58:00Z', actorUsername: null, targetUsername: 'admin', targetIsAdmin: true, ipTag: 'a1b2c3d4', ...extra }) as AuditEntry;

describe('registros de exemplo no histórico', () => {
  it('o banco simulado semeia todos os registros de auditoria como exemplo', () => {
    const { audit } = loadDb();
    expect(audit.length).toBeGreaterThan(0);
    expect(audit.every((e) => e.sample === true)).toBe(true);
  });

  it('eventos novos do modo simulado não são exemplo', async () => {
    vi.stubEnv('VITE_API_MOCK', 'true');
    const { mockCall } = await import('./lib/api-mock');
    await mockCall('login', { username: 'admin', password: 'errada' });
    const first = loadDb().audit[0];
    if (!first) throw new Error('sem evento');
    expect(first).toMatchObject({ event: 'login_fail', targetUsername: 'admin' });
    expect(first.sample).toBeUndefined();
    expect(isAdminAlert(first)).toBe(true);
  });

  it('exemplo só vale no modo simulado e não conta como alerta da conta admin', () => {
    vi.stubEnv('VITE_API_MOCK', 'true');
    expect(isSampleEntry(failOnAdmin({ sample: true }))).toBe(true);
    expect(isAdminAlert(failOnAdmin({ sample: true }))).toBe(false);
    expect(isAdminAlert(failOnAdmin())).toBe(true);
    vi.stubEnv('VITE_API_MOCK', 'false');
    // Fora do modo simulado o campo é ignorado (não existe no contrato real).
    expect(isSampleEntry(failOnAdmin({ sample: true }))).toBe(false);
    expect(isAdminAlert(failOnAdmin({ sample: true }))).toBe(true);
  });

  it('a aba Segurança mostra o selo "Exemplo" e não alerta por registro de exemplo', async () => {
    vi.stubEnv('VITE_API_MOCK', 'true');
    vi.spyOn(api.admin, 'listUsers').mockResolvedValue({ ok: true, data: [] });
    vi.spyOn(api.admin, 'messages').mockResolvedValue({ ok: true, data: [] });
    vi.spyOn(api.admin, 'audit').mockResolvedValue({ ok: true, data: [failOnAdmin({ sample: true })] });
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('tab', { name: /Segurança/ }));
    const list = await screen.findByRole('list', { name: 'Histórico de segurança' });
    const item = within(list).getByRole('listitem');
    expect(item).toHaveTextContent('Exemplo');
    expect(item).not.toHaveTextContent('Conta admin');
    expect(screen.queryByText('Atenção: tentativas na conta de administrador')).not.toBeInTheDocument();
  });
});

describe('aviso "Modo de teste" nas telas de entrada', () => {
  it.each([PATHS.login, PATHS.register])('aparece em %s só com o modo simulado ligado', async (path) => {
    vi.stubEnv('VITE_API_MOCK', 'true');
    const { unmount } = renderApp(path);
    expect(await screen.findByRole('button', { name: 'Zerar dados de teste' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Modo de teste' })).toBeInTheDocument();
    unmount();

    vi.stubEnv('VITE_API_MOCK', 'false');
    renderApp(path);
    await screen.findAllByRole('button');
    expect(screen.queryByRole('button', { name: 'Zerar dados de teste' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Modo de teste/)).not.toBeInTheDocument();
  });

  it('"Zerar dados de teste" apaga o banco e a sessão simulados e recarrega', async () => {
    const db = loadDb();
    db.users = db.users.map((u) => (u.username === 'admin' ? { ...u, password: 'senha-antiga' } : u));
    saveDb(db);
    localStorage.setItem('equilibrio-merk-mock-session', db.users[0]?.id ?? 'x');
    const reload = vi.fn();
    render(<MockModeNotice reload={reload} />);
    await userEvent.click(screen.getByRole('button', { name: 'Zerar dados de teste' }));
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(localStorage.getItem('equilibrio-merk-mock-db')).toBeNull();
    expect(localStorage.getItem('equilibrio-merk-mock-session')).toBeNull();
    expect(loadDb().users.find((u) => u.username === 'admin')?.password).toBe('senha-admin-de-teste-123');
  });
});
