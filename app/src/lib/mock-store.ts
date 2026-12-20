import type { AdminMessage, AdminUser, AuditEntry, AuditEvent, ListItem, ListsSnapshot, Unit } from './api-types';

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
  /** Parte 2: listas, sublistas, itens e compras de cada usuário (chave = id do usuário). */
  lists: Record<string, ListsSnapshot>;
}

export const ANA_ID = '00000000-0000-4000-8000-000000000002';
export const SAMPLE_LIST_ID = '30000000-0000-4000-8000-000000000001';

/** Listas de exemplo da conta "ana" (dados fictícios). */
export function seedAnaLists(): ListsSnapshot {
  const at = '2026-12-18T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  const L1 = SAMPLE_LIST_ID;
  const L2 = '30000000-0000-4000-8000-000000000002';
  const S1 = '31000000-0000-4000-8000-000000000001';
  const S2 = '31000000-0000-4000-8000-000000000002';
  let n = 0;
  const item = (listId: string, sectionId: string | null, name: string, quantity: number, unit: Unit, priceCents: number | null, checked = false): ListItem => {
    n += 1;
    return { ...row, id: `32000000-0000-4000-8000-${String(n).padStart(12, '0')}`, listId, sectionId, name, quantity, unit, priceCents, checked, position: n };
  };
  return {
    lists: [
      { ...row, id: L1, name: 'Compra do mês', limitCents: 30000, position: 0 },
      { ...row, id: L2, name: 'Feira de sábado', limitCents: null, position: 1 },
    ],
    sections: [
      { ...row, id: S1, listId: L1, name: 'Limpeza', position: 0 },
      { ...row, id: S2, listId: L1, name: 'Padaria', position: 1 },
    ],
    items: [
      item(L1, null, 'Arroz 5 kg', 1, 'pacote', 2490, true),
      item(L1, null, 'Feijão carioca 1 kg', 2, 'pacote', 899),
      item(L1, S1, 'Sabão líquido 3 L', 1, 'un', 4290, true),
      item(L1, S1, 'Detergente 500 ml', 5, 'un', 249),
      item(L1, S1, 'Esponja', 1, 'pacote', null),
      item(L1, S2, 'Pão francês', 0.5, 'kg', 1790),
      item(L1, S2, 'Ovos', 1, 'duzia', 1290),
      item(L2, null, 'Tomate', 1.2, 'kg', 899),
      item(L2, null, 'Banana', 1, 'duzia', null),
    ],
    purchases: [
      {
        id: '33000000-0000-4000-8000-000000000001',
        listName: 'Compra do mês',
        finishedAt: '2026-11-21T15:30:00.000Z',
        totalCents: 8178,
        limitCents: 30000,
        items: [
          { name: 'Arroz 5 kg', section: null, quantity: 1, unit: 'pacote', price_cents: 2390, line_cents: 2390 },
          { name: 'Sabão líquido 3 L', section: 'Limpeza', quantity: 1, unit: 'un', price_cents: 4190, line_cents: 4190 },
          { name: 'Pão francês', section: 'Padaria', quantity: 1, unit: 'kg', price_cents: 1598, line_cents: 1598 },
        ],
      },
    ],
  };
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
    lists: { [ANA_ID]: seedAnaLists() },
  };
}

export function loadDb(): MockDb {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const db = JSON.parse(raw) as MockDb;
      db.lists ??= { [ANA_ID]: seedAnaLists() }; // banco salvo antes da Parte 2
      return db;
    }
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
