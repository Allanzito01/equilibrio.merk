import { beforeEach, describe, expect, it } from 'vitest';
import { mockApplyListOps, mockListsFetch, mockShareCall, mockShareStatus } from '../api-mock';
import type { ListOp, ShareOpenOutput, ShareReadOutput } from '../api-types';
import { ANA_ID, loadDb, resetMockDb, SAMPLE_LIST_ID, SAMPLE_SHARE_CODE, saveDb, setMockSessionUserId } from '../mock-store';

/*
 * Parte 4 no "servidor" simulado: as mesmas regras da 0017 e da função `share` (docs/api.md,
 * "Link compartilhado"). O comprador não tem conta: a sessão simulada da conta não conta.
 */

const id = (n: number) => `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L2 = '30000000-0000-4000-8000-000000000002';

async function share<T>(body: Record<string, unknown>) {
  return mockShareCall(body) as Promise<{ status: number; body: { ok: true; data: T } | { ok: false; error: { code: string; message: string; opIndex?: number | null } } }>;
}

async function openSample(nickname?: string): Promise<string> {
  const r = await share<ShareOpenOutput>({ action: 'open', code: SAMPLE_SHARE_CODE, nickname, accept18: true, acceptTerms: true });
  if (!r.body.ok) throw new Error(r.body.error.code);
  return r.body.data.sessionToken;
}

function errorOf(r: { status: number; body: { ok: boolean; error?: { code: string } } }) {
  return { status: r.status, code: r.body.ok ? 'ok' : r.body.error?.code };
}

beforeEach(() => {
  resetMockDb();
  setMockSessionUserId(ANA_ID);
});

describe('dono: share.create / share.cancel / share_status', () => {
  it('gera o link sozinho no lote: o código (43, base64url) volta só na resposta; o status nunca traz código', () => {
    const r = mockApplyListOps([{ op: 'share.create', id: id(1), listId: L2 } as never]);
    expect(r).toMatchObject({ ok: true, applied: 1 });
    const code = r.ok ? r.shareCode : undefined;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const status = mockShareStatus(L2);
    expect(status.ok && status.data).toMatchObject({ id: id(1), status: 'active', sessions: 0, devices: [] });
    expect(JSON.stringify(status)).not.toContain(code as string);
    // com outra op no mesmo lote → invalid_input
    expect(mockApplyListOps([{ op: 'share.create', id: id(2), listId: L2 } as never, { op: 'list.update', id: L2, name: 'X' }])).toMatchObject({
      ok: false,
      error: { code: 'invalid_input', message: 'Gere o link sozinho, sem outras alterações no mesmo envio.' },
    });
  });

  it('D1: gerar de novo cancela o anterior e mata as sessões dele; cancelar é idempotente', async () => {
    const token = await openSample('Bia');
    expect(mockApplyListOps([{ op: 'share.create', id: id(3), listId: SAMPLE_LIST_ID } as never])).toMatchObject({ ok: true });
    expect(errorOf(await share({ action: 'read', sessionToken: token }))).toEqual({ status: 410, code: 'share_expired' });
    expect(errorOf(await share({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true }))).toEqual({ status: 410, code: 'share_expired' });
    expect(mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never])).toEqual({ ok: true, applied: 1 });
    expect(mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never])).toEqual({ ok: true, applied: 0 });
    const status = mockShareStatus(SAMPLE_LIST_ID);
    expect(status.ok && status.data).toMatchObject({ id: id(3), status: 'cancelled', sessions: 0, devices: [] });
  });

  it('lista de outra conta ou na lixeira → not_found; 20 links por dia → limit_reached', () => {
    setMockSessionUserId('00000000-0000-4000-8000-000000000001'); // admin, sem a lista da ana
    expect(mockApplyListOps([{ op: 'share.create', id: id(4), listId: SAMPLE_LIST_ID } as never])).toMatchObject({ ok: false, error: { code: 'not_found' } });
    setMockSessionUserId(ANA_ID);
    expect(mockApplyListOps([{ op: 'list.delete', id: L2 }])).toMatchObject({ ok: true });
    expect(mockApplyListOps([{ op: 'share.create', id: id(5), listId: L2 } as never])).toMatchObject({ ok: false, error: { code: 'not_found' } });
    for (let n = 0; n < 19; n++) expect(mockApplyListOps([{ op: 'share.create', id: id(10 + n), listId: SAMPLE_LIST_ID } as never]).ok).toBe(true);
    // 1 (exemplo) + 19 = 20 hoje
    expect(mockApplyListOps([{ op: 'share.create', id: id(40), listId: SAMPLE_LIST_ID } as never])).toMatchObject({
      ok: false,
      error: { code: 'limit_reached', message: 'Você já gerou 20 links hoje. Tente de novo amanhã.' },
    });
  });

  it('D8: finalizar expira o link na hora; mandar a lista para a lixeira cancela', async () => {
    const token = await openSample();
    expect(mockApplyListOps([{ op: 'list.finalize', id: SAMPLE_LIST_ID, purchaseId: id(50), reuse: true }])).toMatchObject({ ok: true });
    expect(errorOf(await share({ action: 'ops', sessionToken: token, ops: [{ op: 'item.update', id: '32000000-0000-4000-8000-000000000001', checked: true }] }))).toEqual({
      status: 410,
      code: 'share_expired',
    });
    expect(mockShareStatus(SAMPLE_LIST_ID)).toMatchObject({ ok: true, data: { status: 'expired' } });
    mockApplyListOps([{ op: 'share.create', id: id(51), listId: L2 } as never]);
    mockApplyListOps([{ op: 'list.delete', id: L2 }]);
    expect(mockShareStatus(L2)).toMatchObject({ ok: true, data: { status: 'cancelled' } });
  });

  it('o link que passou dos 7 dias aparece "expired" e não abre', async () => {
    const db = loadDb();
    const link = db.shareLinks?.[0];
    if (!link) throw new Error('sem link de exemplo');
    link.expiresAt = new Date(Date.now() - 1000).toISOString();
    saveDb(db);
    expect(mockShareStatus(SAMPLE_LIST_ID)).toMatchObject({ ok: true, data: { status: 'expired', sessions: 0, devices: [] } });
    expect(errorOf(await share({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true }))).toEqual({ status: 410, code: 'share_expired' });
  });
});

describe('comprador: open / read / ops / leave (D3–D6, D10)', () => {
  it('open exige 18+ e aceite; apelido até 30 (limpo; vazio = sem apelido); código ruim → a mesma resposta 410', async () => {
    expect(errorOf(await share({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: false, acceptTerms: true }))).toEqual({ status: 400, code: 'invalid_input' });
    expect(errorOf(await share({ action: 'open', code: SAMPLE_SHARE_CODE, nickname: 'x'.repeat(31), accept18: true, acceptTerms: true }))).toEqual({ status: 400, code: 'invalid_input' });
    for (const code of ['nao-existe', 'A'.repeat(43), 42, null]) {
      const r = await share({ action: 'open', code, accept18: true, acceptTerms: true });
      expect(r).toMatchObject({ status: 410, body: { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.' } } });
    }
    await openSample('   ');
    const status = mockShareStatus(SAMPLE_LIST_ID);
    expect(status.ok && status.data?.devices.map((d) => d.nickname)).toEqual(['Maria', null]);
  });

  it('6º aparelho → share_full (409); sair libera a vaga', async () => {
    const tokens = [];
    for (let n = 0; n < 4; n++) tokens.push(await openSample(`A${n}`)); // + Maria = 5
    expect(errorOf(await share({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true }))).toEqual({ status: 409, code: 'share_full' });
    expect(await share({ action: 'leave', sessionToken: tokens[0] })).toEqual({ status: 200, body: { ok: true, data: null } });
    expect(await share({ action: 'leave', sessionToken: tokens[0] })).toEqual({ status: 200, body: { ok: true, data: null } }); // idempotente
    expect(errorOf(await share({ action: 'read', sessionToken: tokens[0] }))).toEqual({ status: 410, code: 'share_expired' });
    await openSample('Nova');
  });

  it('read traz só a lista do link: sem lixeira, sem histórico, mercados, preços pagos ou outras listas', async () => {
    const token = await openSample();
    mockApplyListOps([{ op: 'item.delete', id: '32000000-0000-4000-8000-000000000005' }]); // Esponja → lixeira
    const r = await share<ShareReadOutput>({ action: 'read', sessionToken: token });
    if (!r.body.ok) throw new Error('falhou');
    const data = r.body.data;
    expect(Object.keys(data).sort()).toEqual(['expiresAt', 'items', 'list', 'sections']);
    expect(data.list).toEqual({ id: SAMPLE_LIST_ID, name: 'Compra do mês', limitCents: 30000, marketName: 'Mercado Bom Preço' });
    expect(data.items.map((i) => i.name)).not.toContain('Esponja');
    expect(data.items.map((i) => i.name)).not.toContain('Tomate'); // de outra lista
    expect(data.items).toHaveLength(6);
    expect(Object.keys(data.items[0] ?? {}).sort()).toEqual(['checked', 'id', 'name', 'position', 'priceCents', 'quantity', 'sectionId', 'unavailable', 'unit', 'updatedAt']);
    const raw = JSON.stringify(data);
    for (const leak of ['purchases', 'pricePoints', 'markets', 'Atacadão', 'shopper', 'Feira de sábado']) expect(raw).not.toContain(leak);
  });

  it('D4: só item.create/update/delete na lista do link; o resto → forbidden; fora da lista → not_found', async () => {
    const token = await openSample('Bia');
    const ops = async (list: unknown[]) => errorOf(await share({ action: 'ops', sessionToken: token, ops: list }));
    const forbidden: ListOp[] = [
      { op: 'list.update', id: SAMPLE_LIST_ID, name: 'X' },
      { op: 'list.finalize', id: SAMPLE_LIST_ID, purchaseId: id(60), reuse: true },
      { op: 'section.create', id: id(61), listId: SAMPLE_LIST_ID, name: 'S' },
      { op: 'item.restore', id: '32000000-0000-4000-8000-000000000001' },
      { op: 'trash.empty' },
      { op: 'market.create', id: id(62), name: 'M' },
    ];
    for (const op of forbidden) expect(await ops([op])).toEqual({ status: 403, code: 'forbidden' });
    expect(await ops([{ op: 'share.cancel', listId: SAMPLE_LIST_ID }])).toEqual({ status: 403, code: 'forbidden' });
    expect(await ops([{ op: 'nao.existe' }])).toEqual({ status: 400, code: 'invalid_input' });
    expect(await ops([{ op: 'item.update', id: '32000000-0000-4000-8000-000000000001', position: 3 }])).toEqual({ status: 400, code: 'invalid_input' });
    // item de outra lista da ana / lista de outra / sublista de outra lista
    expect(await ops([{ op: 'item.update', id: '32000000-0000-4000-8000-000000000008', checked: true }])).toEqual({ status: 404, code: 'not_found' });
    expect(await ops([{ op: 'item.create', id: id(63), listId: L2, name: 'X', quantity: 1, unit: 'un' }])).toEqual({ status: 404, code: 'not_found' });
    expect(await ops([{ op: 'item.create', id: '32000000-0000-4000-8000-000000000008', listId: SAMPLE_LIST_ID, name: 'X', quantity: 1, unit: 'un' }])).toEqual({ status: 403, code: 'forbidden' });
    // nada foi aplicado
    expect(mockListsFetch().ok && (mockListsFetch() as { data: { lists: { name: string }[] } }).data.lists[0]?.name).toBe('Compra do mês');
  });

  it('D6: o que o comprador cria/altera/manda para a lixeira fica marcado com o apelido; o dono alterando tira a marca', async () => {
    const token = await openSample('Bia');
    const arroz = '32000000-0000-4000-8000-000000000001';
    const r = await share({
      action: 'ops',
      sessionToken: token,
      ops: [
        { op: 'item.create', id: id(70), listId: SAMPLE_LIST_ID, name: 'Café', quantity: 1, unit: 'pacote', priceCents: 1890 },
        { op: 'item.update', id: arroz, checked: false, priceCents: 2290 },
        { op: 'item.delete', id: '32000000-0000-4000-8000-000000000004' },
      ],
    });
    expect(r).toEqual({ status: 200, body: { ok: true, data: { applied: 3 } } });
    const items = () => (mockListsFetch() as unknown as { ok: true; data: { items: Record<string, unknown>[] } }).data.items;
    const byId = (x: string) => items().find((i) => i.id === x);
    expect(byId(id(70))).toMatchObject({ shopperMarked: true, shopperNickname: 'Bia' });
    expect(byId(arroz)).toMatchObject({ shopperMarked: true, shopperNickname: 'Bia', priceCents: 2290 });
    expect(byId('32000000-0000-4000-8000-000000000004')).toMatchObject({ shopperMarked: true, deletedAt: expect.any(String) });
    expect(items().every((i) => !('shopperSessionId' in i))).toBe(true); // o app não lê a sessão
    // reenvio (fila offline) é idempotente
    expect((await share({ action: 'ops', sessionToken: token, ops: [{ op: 'item.create', id: id(70), listId: SAMPLE_LIST_ID, name: 'Café', quantity: 1, unit: 'pacote' }, { op: 'item.delete', id: '32000000-0000-4000-8000-000000000004' }] })).status).toBe(200);
    // o dono altera: a marca sai
    expect(mockApplyListOps([{ op: 'item.update', id: arroz, checked: true }])).toMatchObject({ ok: true });
    expect(byId(arroz)).toMatchObject({ shopperMarked: false, shopperNickname: null });
    // a marca não vai para o retrato da compra
    mockApplyListOps([{ op: 'list.finalize', id: SAMPLE_LIST_ID, purchaseId: id(71), reuse: true }]);
    expect(JSON.stringify(loadDb().lists[ANA_ID]?.purchases.find((p) => p.id === id(71)))).not.toContain('shopper');
  });

  it('teto de 300 itens da lista vale pelo link (limit_reached com opIndex)', async () => {
    const token = await openSample();
    const ops = Array.from({ length: 200 }, (_, n) => ({ op: 'item.create', id: id(1000 + n), listId: SAMPLE_LIST_ID, name: `I${n}`, quantity: 1, unit: 'un' }));
    expect((await share({ action: 'ops', sessionToken: token, ops })).status).toBe(200);
    const more = Array.from({ length: 100 }, (_, n) => ({ op: 'item.create', id: id(2000 + n), listId: SAMPLE_LIST_ID, name: `J${n}`, quantity: 1, unit: 'un' }));
    const r = await share({ action: 'ops', sessionToken: token, ops: more });
    expect(r).toMatchObject({ status: 409, body: { ok: false, error: { code: 'limit_reached', opIndex: 93 } } }); // 7 + 200 + 93 = 300
  });

  it('dono desativado ou lista na lixeira: a sessão morre (410)', async () => {
    const token = await openSample();
    const db = loadDb();
    const ana = db.users.find((u) => u.id === ANA_ID);
    if (!ana) throw new Error('sem ana');
    ana.status = 'disabled';
    saveDb(db);
    expect(errorOf(await share({ action: 'read', sessionToken: token }))).toEqual({ status: 410, code: 'share_expired' });
    expect(errorOf(await share({ action: 'read', sessionToken: 'curto' }))).toEqual({ status: 410, code: 'share_expired' });
    expect(errorOf(await share({ action: 'x' }))).toEqual({ status: 400, code: 'invalid_input' });
  });
});
