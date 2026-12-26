import type { AdminMessage, AdminUser, AuditEntry, AuditEvent, ListItem, ListsSnapshot, Market, PricePoint, Purchase, Unit } from './api-types';
import { lineCents } from './lists/money';
import { basePriceCents, baseUnit, itemKey } from './lists/prices';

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
  /** Parte 4: links compartilhados e sessões de comprador (simulados). */
  shareLinks?: MockShareLink[];
  shareSessions?: MockShareSession[];
  /** Grupos automáticos (0019): memória item → grupo de cada conta (chave = id do usuário). */
  categories?: Record<string, Record<string, MockCategory>>;
}

export interface MockCategory {
  group: string;
  subgroup: string | null;
  hits: number;
  updatedAt: string;
}

/**
 * Link compartilhado SIMULADO. O banco de verdade guarda só sha256(código); aqui, que é só para
 * desenvolver (nunca entra no build de produção), o código fica em claro para o exemplo abrir.
 */
export interface MockShareLink {
  id: string;
  ownerId: string;
  listId: string;
  code: string;
  status: 'active' | 'cancelled' | 'expired';
  expiresAt: string;
  createdAt: string;
  cancelledAt: string | null;
  expiredAt: string | null;
}

export interface MockShareSession {
  id: string;
  linkId: string;
  token: string;
  nickname: string | null;
  createdAt: string;
  lastSeenAt: string;
}

/** Validade do link (D2): 7 dias. */
export const SHARE_DAYS = 7;
/** Código do link de exemplo da "ana" (43 caracteres base64url, como os de verdade). */
export const SAMPLE_SHARE_CODE = 'exemplo-de-link-do-comprador-ana-0123456789';
export const SAMPLE_SHARE_LINK_ID = '35000000-0000-4000-8000-000000000001';
export const SAMPLE_SHARE_SESSION_ID = '36000000-0000-4000-8000-000000000001';

export const ANA_ID = '00000000-0000-4000-8000-000000000002';
export const SAMPLE_LIST_ID = '30000000-0000-4000-8000-000000000001';

export const SAMPLE_MARKET_ID = '34000000-0000-4000-8000-000000000001';

type SampleLine = [name: string, section: string | null, quantity: number, unit: Unit, priceCents: number | null];

/**
 * Parte 3: mercados, compras do histórico e os preços pagos delas, para a "ana" ver o último
 * preço, a estimativa e a comparação funcionando (nomes e preços fictícios).
 */
function seedAnaShopping(): Pick<ListsSnapshot, 'purchases' | 'markets' | 'pricePoints'> {
  const at = '2026-11-01T10:00:00.000Z';
  const markets: Market[] = [
    { id: SAMPLE_MARKET_ID, name: 'Mercado Bom Preço', note: 'Centro', position: 0, createdAt: at, updatedAt: at },
    { id: '34000000-0000-4000-8000-000000000002', name: 'Atacadão da Vila', note: 'Vila Nova', position: 1, createdAt: at, updatedAt: at },
    { id: '34000000-0000-4000-8000-000000000003', name: 'Hortifrúti São José', note: null, position: 2, createdAt: at, updatedAt: at },
  ];
  const [bomPreco, atacadao, horti] = markets as [Market, Market, Market];
  const purchases: Purchase[] = [];
  const pricePoints: PricePoint[] = [];
  const buy = (n: number, finishedAt: string, market: Market, listName: string, limitCents: number | null, lines: SampleLine[]) => {
    const id = `33000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const items = lines.map(([name, section, quantity, unit, price]) => ({
      name, section, quantity, unit, price_cents: price, line_cents: price === null ? 0 : lineCents(quantity, price),
    }));
    purchases.push({
      id, listName, finishedAt, limitCents, marketId: market.id, marketName: market.name, items,
      totalCents: items.reduce((sum, i) => sum + i.line_cents, 0),
    });
    items.forEach((i, k) => {
      const key = itemKey(i.name);
      if (i.price_cents === null || !key) return;
      pricePoints.push({
        id: `35000000-0000-4000-8000-${String(n * 100 + k).padStart(12, '0')}`,
        purchaseId: id, marketId: market.id, marketName: market.name, name: i.name, nameKey: key,
        unit: i.unit, baseUnit: baseUnit(i.unit), quantity: i.quantity,
        unitPriceCents: basePriceCents(i.unit, i.price_cents), boughtAt: finishedAt,
      });
    });
  };
  buy(1, '2026-11-21T15:30:00.000Z', bomPreco, 'Compra do mês', 30000, [
    ['Arroz 5 kg', null, 1, 'pacote', 2390],
    ['Feijão carioca 1 kg', null, 2, 'pacote', 849],
    ['Sabão líquido 3 L', 'Limpeza', 1, 'un', 4190],
    ['Detergente 500 ml', 'Limpeza', 5, 'un', 239],
    ['Esponja', 'Limpeza', 1, 'pacote', 399],
    ['Pão francês', 'Padaria', 1, 'kg', 1598],
    ['Ovos', 'Padaria', 1, 'duzia', 1190],
  ]);
  buy(2, '2026-12-05T11:00:00.000Z', atacadao, 'Compra do mês', 30000, [
    ['Arroz 5 kg', null, 2, 'pacote', 2290],
    ['Feijão carioca 1 kg', null, 2, 'pacote', 799],
    ['Sabão líquido 3 L', 'Limpeza', 1, 'un', 3990],
    ['Detergente 500 ml', 'Limpeza', 6, 'un', 229],
    ['Esponja', 'Limpeza', 2, 'pacote', 349],
    ['Pão francês', 'Padaria', 1, 'kg', 1690],
    ['Ovos', 'Padaria', 2, 'duzia', 1090],
  ]);
  buy(3, '2026-12-12T09:15:00.000Z', horti, 'Feira de sábado', null, [
    ['Tomate', null, 1.5, 'kg', 799],
    ['Banana', null, 1, 'duzia', 690],
    ['Pão francês', null, 500, 'g', 2],
  ]);
  purchases.reverse(); // do mais novo para o mais antigo (como o select ordenado)
  return { purchases, markets, pricePoints };
}

/** Listas de exemplo da conta "ana" (dados fictícios). */
export function seedAnaLists(): ListsSnapshot {
  const at = '2026-12-18T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  const L1 = SAMPLE_LIST_ID;
  const L2 = '30000000-0000-4000-8000-000000000002';
  const S1 = '31000000-0000-4000-8000-000000000001';
  const S2 = '31000000-0000-4000-8000-000000000002';
  let n = 0;
  // Parte 4: alterações feitas pelo link de exemplo ("Maria") e por um comprador que já saiu.
  const maria = { shopperMarked: true, shopperNickname: 'Maria', shopperSessionId: SAMPLE_SHARE_SESSION_ID };
  const item = (listId: string, sectionId: string | null, name: string, quantity: number, unit: Unit, priceCents: number | null, checked = false): ListItem => {
    n += 1;
    return { ...row, id: `32000000-0000-4000-8000-${String(n).padStart(12, '0')}`, listId, sectionId, name, quantity, unit, priceCents, checked, position: n };
  };
  return {
    lists: [
      { ...row, id: L1, name: 'Compra do mês', limitCents: 30000, marketId: SAMPLE_MARKET_ID, position: 0 },
      { ...row, id: L2, name: 'Feira de sábado', limitCents: null, position: 1 },
    ],
    sections: [
      { ...row, id: S1, listId: L1, name: 'Limpeza', position: 0 },
      { ...row, id: S2, listId: L1, name: 'Padaria', position: 1 },
    ],
    items: [
      item(L1, null, 'Arroz 5 kg', 1, 'pacote', 2490, true),
      { ...item(L1, null, 'Feijão carioca 1 kg', 2, 'pacote', 899), ...maria },
      item(L1, S1, 'Sabão líquido 3 L', 1, 'un', 4290, true),
      item(L1, S1, 'Detergente 500 ml', 5, 'un', 249),
      item(L1, S1, 'Esponja', 1, 'pacote', null),
      item(L1, S2, 'Pão francês', 0.5, 'kg', 1790),
      { ...item(L1, S2, 'Ovos', 1, 'duzia', 1290), shopperMarked: true, shopperNickname: null, shopperSessionId: null },
      item(L2, null, 'Tomate', 1.2, 'kg', 899),
      item(L2, null, 'Banana', 1, 'duzia', null),
    ],
    ...seedAnaShopping(),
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
    ...seedAnaShare(),
  };
}

/** Parte 4: um link ativo da "Compra do mês", aberto num aparelho com o apelido "Maria". */
function seedAnaShare(now: number = Date.now()): Pick<MockDb, 'shareLinks' | 'shareSessions'> {
  const created = new Date(now - 60 * 60_000).toISOString();
  return {
    shareLinks: [
      {
        id: SAMPLE_SHARE_LINK_ID,
        ownerId: ANA_ID,
        listId: SAMPLE_LIST_ID,
        code: SAMPLE_SHARE_CODE,
        status: 'active',
        expiresAt: new Date(now - 60 * 60_000 + SHARE_DAYS * 86_400_000).toISOString(),
        createdAt: created,
        cancelledAt: null,
        expiredAt: null,
      },
    ],
    shareSessions: [
      // O token de exemplo não serve para nada fora do simulado (quem abre o link ganha outro).
      { id: SAMPLE_SHARE_SESSION_ID, linkId: SAMPLE_SHARE_LINK_ID, token: 'sessao-de-exemplo-da-maria', nickname: 'Maria', createdAt: created, lastSeenAt: new Date(now - 5 * 60_000).toISOString() },
    ],
  };
}

export function loadDb(): MockDb {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const db = JSON.parse(raw) as MockDb;
      db.lists ??= { [ANA_ID]: seedAnaLists() }; // banco salvo antes da Parte 2
      for (const snapshot of Object.values(db.lists)) {
        snapshot.markets ??= []; // banco salvo antes da Parte 3
        snapshot.pricePoints ??= [];
      }
      db.shareLinks ??= []; // banco salvo antes da Parte 4
      db.shareSessions ??= [];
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
