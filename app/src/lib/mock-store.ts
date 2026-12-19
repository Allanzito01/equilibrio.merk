import type { AdminMessage, AdminUser, AuditEntry, AuditEvent } from './api-types';

/*
 * "Banco" do modo SIMULADO (VITE_API_MOCK=true, só fora de produção). Guardado no
 * localStorage para sobreviver a recarregar a página nos testes E2E. Nada aqui é real.
 */

export const MOCK_PASSWORD = 'senha-de-teste-123';
export const MOCK_ADMIN_PASSWORD = 'senha-admin-de-teste-123';
const DB_KEY = 'equilibrio-merk-mock-db';
const SESSION_KEY = 'equilibrio-merk-mock-session';

export interface MockUser extends AdminUser {
  password: string;
  mustChangePassword: boolean;
}

/**
 * Registro de auditoria do modo simulado. `sample: true` marca os registros semeados (de exemplo),
 * que a tela mostra com o selo "Exemplo". Esse campo só existe aqui: não faz parte do contrato real.
 */
export type MockAuditEntry = AuditEntry & { sample?: true };

export interface MockDb {
  users: MockUser[];
  messages: (AdminMessage & { senderId: string | null })[];
  audit: MockAuditEntry[];
  failures: Record<string, { count: number; lockedUntil: number }>;
  seq: number;
}

function seed(): MockDb {
  const user = (u: Partial<MockUser> & Pick<MockUser, 'id' | 'username'>): MockUser => ({
    role: 'user',
    status: 'active',
    disabledReason: null,
    createdAt: '2026-12-01T12:00:00.000Z',
    lastSeenAt: null,
    password: MOCK_PASSWORD,
    mustChangePassword: false,
    ...u,
  });
  return {
    users: [
      user({ id: '00000000-0000-4000-8000-000000000001', username: 'admin', role: 'admin', password: MOCK_ADMIN_PASSWORD, createdAt: '2026-11-30T09:00:00.000Z', lastSeenAt: '2026-12-19T08:00:00.000Z' }),
      user({ id: '00000000-0000-4000-8000-000000000002', username: 'ana', lastSeenAt: '2026-12-18T20:10:00.000Z' }),
      user({ id: '00000000-0000-4000-8000-000000000003', username: 'pendente', status: 'pending', createdAt: '2026-12-18T15:00:00.000Z' }),
      user({ id: '00000000-0000-4000-8000-000000000004', username: 'desativado', status: 'disabled', disabledReason: 'inactivity', createdAt: '2026-08-01T10:00:00.000Z', lastSeenAt: '2026-09-01T10:00:00.000Z' }),
      user({ id: '00000000-0000-4000-8000-000000000005', username: 'trocar', mustChangePassword: true, createdAt: '2026-12-10T10:00:00.000Z' }),
    ],
    messages: [
      { id: '10000000-0000-4000-8000-000000000001', senderId: null, senderUsername: null, nickname: 'Visitante', message: 'Fiz o cadastro ontem. Quando ele é aprovado?', status: 'open', reply: null, repliedAt: null, createdAt: '2026-12-18T16:00:00.000Z' },
    ],
    audit: [
      { id: '3', event: 'login_fail', actorId: null, targetId: '00000000-0000-4000-8000-000000000001', createdAt: '2026-12-19T07:58:00.000Z', actorUsername: null, targetUsername: 'admin', targetIsAdmin: true, ipTag: 'a1b2c3d4', sample: true },
      { id: '2', event: 'register', actorId: '00000000-0000-4000-8000-000000000003', targetId: '00000000-0000-4000-8000-000000000003', createdAt: '2026-12-18T15:00:00.000Z', actorUsername: 'pendente', targetUsername: 'pendente', targetIsAdmin: false, ipTag: '9f8e7d6c', sample: true },
      { id: '1', event: 'login_ok', actorId: '00000000-0000-4000-8000-000000000002', targetId: '00000000-0000-4000-8000-000000000002', createdAt: '2026-12-18T20:10:00.000Z', actorUsername: 'ana', targetUsername: 'ana', targetIsAdmin: false, ipTag: '5a6b7c8d', sample: true },
    ],
    failures: {},
    seq: 100,
  };
}

export function loadDb(): MockDb {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) return JSON.parse(raw) as MockDb;
  } catch {
    /* recomeça */
  }
  const db = seed();
  saveDb(db);
  return db;
}

export function saveDb(db: MockDb): void {
  localStorage.setItem(DB_KEY, JSON.stringify(db));
}

/** Apaga o "banco" e a sessão simulados; na próxima leitura o banco volta ao estado semeado. */
export function resetMockDb(): void {
  localStorage.removeItem(DB_KEY);
  localStorage.removeItem(SESSION_KEY);
}

/** Sessão simulada: só o id do usuário "logado". */
export function getMockSessionUserId(): string | null {
  return localStorage.getItem(SESSION_KEY);
}

export function setMockSessionUserId(id: string | null): void {
  if (id) localStorage.setItem(SESSION_KEY, id);
  else localStorage.removeItem(SESSION_KEY);
}

export function nextId(db: MockDb): string {
  db.seq += 1;
  return String(db.seq);
}

export function uuid(db: MockDb): string {
  return `20000000-0000-4000-8000-${nextId(db).padStart(12, '0')}`;
}

export function addAudit(db: MockDb, event: AuditEvent, actor: MockUser | null, target: MockUser | null): void {
  db.audit.unshift({
    id: nextId(db),
    event,
    actorId: actor?.id ?? null,
    targetId: target?.id ?? null,
    createdAt: new Date().toISOString(),
    actorUsername: actor?.username ?? null,
    targetUsername: target?.username ?? null,
    targetIsAdmin: target?.role === 'admin',
    ipTag: 'e2e00000',
  });
}
