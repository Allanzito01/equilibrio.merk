import { beforeEach, describe, expect, it } from 'vitest';
import { mockCall } from './api-mock';
import type { AdminUser, AuditEntry } from './api-types';
import { loadDb, MOCK_ADMIN_PASSWORD, MOCK_PASSWORD, resetMockDb, setMockSessionUserId } from './mock-store';

// O modo simulado precisa imitar o contrato (docs/api.md) para os E2E valerem.
const idOf = (username: string) => {
  const user = loadDb().users.find((u) => u.username === username);
  if (!user) throw new Error(`sem ${username}`);
  return user.id;
};

describe('mock · admin.delete_user (QA-05)', () => {
  beforeEach(() => {
    resetMockDb();
    setMockSessionUserId(idOf('admin'));
  });

  it('recusar cadastro pendente: some da lista, deixa só o evento account_delete', async () => {
    const id = idOf('pendente');
    expect(await mockCall('admin', { action: 'delete_user', userId: id })).toEqual({ ok: true, data: null });
    const list = await mockCall<AdminUser[]>('admin', { action: 'list_users' });
    expect(list.ok && list.data.map((u) => u.username)).not.toContain('pendente');
    const audit = await mockCall<AuditEntry[]>('admin', { action: 'audit' });
    expect(audit.ok && audit.data[0]).toMatchObject({ event: 'account_delete', actorUsername: 'admin', targetId: id });
  });

  it('excluir conta ativa apaga também as mensagens dela e impede o login', async () => {
    setMockSessionUserId(idOf('ana'));
    await mockCall('contact', { message: 'mensagem da ana', website: '' });
    setMockSessionUserId(idOf('admin'));
    await mockCall('admin', { action: 'delete_user', userId: idOf('ana') });
    expect(loadDb().messages.some((m) => m.message === 'mensagem da ana')).toBe(false);
    const login = await mockCall('login', { username: 'ana', password: MOCK_PASSWORD });
    expect(!login.ok && login.error.code).toBe('invalid_credentials');
  });

  it('conta de admin não pode ser excluída pelo painel', async () => {
    const result = await mockCall('admin', { action: 'delete_user', userId: idOf('admin') });
    expect(!result.ok && result.error.code).toBe('forbidden');
    expect(loadDb().users.some((u) => u.username === 'admin')).toBe(true);
  });

  it('só admin pode excluir; id inexistente → invalid_input', async () => {
    expect(await mockCall('admin', { action: 'delete_user', userId: 'nao-existe' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    setMockSessionUserId(idOf('ana'));
    expect(await mockCall('admin', { action: 'delete_user', userId: idOf('pendente') })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(MOCK_ADMIN_PASSWORD).not.toBe(MOCK_PASSWORD);
  });
});
