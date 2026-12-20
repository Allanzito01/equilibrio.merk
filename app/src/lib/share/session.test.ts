import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  captureShareCode,
  clearShopperStorage,
  forgetShareCode,
  hasExpiredShopperSession,
  loadShopperSession,
  peekShareCode,
  saveShopperSession,
  SHARE_SESSION_KEY,
  SHOPPER_KEYS,
} from './session';
import { sendResultFromShare, snapshotFromRead } from './backend';

const CODE = 'abcdefghijABCDEFGHIJ0123456789-_abcdefghij';
const CODE43 = `${CODE}k`;

afterEach(() => {
  forgetShareCode();
  localStorage.clear();
});

describe('código no fragmento (D2)', () => {
  it('lê #c= na rota do link, guarda só na memória e tira o fragmento da barra', () => {
    const replaceState = vi.fn();
    captureShareCode({ pathname: '/compartilhada', search: '', hash: `#c=${CODE43}` }, { replaceState, state: null });
    expect(peekShareCode()).toBe(CODE43);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/compartilhada');
    expect(JSON.stringify({ ...localStorage })).not.toContain(CODE43);
  });

  it('código malformado vira "" (link que não vale); outras rotas e fragmento sem c= não mexem no código', () => {
    const replaceState = vi.fn();
    captureShareCode({ pathname: '/compartilhada', search: '', hash: '#c=<script>' }, { replaceState, state: null });
    expect(peekShareCode()).toBe('');
    expect(replaceState).toHaveBeenCalledTimes(1);
    forgetShareCode();
    captureShareCode({ pathname: '/lista', search: '?id=1', hash: `#c=${CODE43}` }, { replaceState, state: null });
    expect(peekShareCode()).toBeNull();
    captureShareCode({ pathname: '/compartilhada', search: '', hash: '#conteudo' }, { replaceState, state: null });
    expect(peekShareCode()).toBeNull();
  });

  it('no app de verdade: a barra fica sem o fragmento', () => {
    window.history.replaceState(null, '', `/compartilhada#c=${CODE43}`);
    captureShareCode();
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/compartilhada');
    expect(peekShareCode()).toBe(CODE43);
  });
});

describe('sessão do comprador no aparelho (D3, D9)', () => {
  const session = { v: 1 as const, token: 'T'.repeat(43), expiresAt: new Date(Date.now() + 60_000).toISOString(), localId: 'local-1', nickname: 'Bia' };

  it('guarda numa chave própria; vencida não vale; limpar apaga sessão, cache e fila', () => {
    saveShopperSession(session);
    expect(loadShopperSession()).toEqual(session);
    expect(loadShopperSession(Date.now() + 120_000)).toBeNull();
    expect(hasExpiredShopperSession(Date.now() + 120_000)).toBe(true);
    localStorage.setItem(SHOPPER_KEYS.queue, '{}');
    localStorage.setItem(SHOPPER_KEYS.cache, '{}');
    localStorage.setItem('equilibrio-merk-lists-queue', 'da conta');
    clearShopperStorage();
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toBeNull();
    expect(localStorage.getItem(SHOPPER_KEYS.queue)).toBeNull();
    expect(localStorage.getItem('equilibrio-merk-lists-queue')).toBe('da conta'); // a da conta fica
  });

  it('formato estranho ou token inválido = sem sessão', () => {
    localStorage.setItem(SHARE_SESSION_KEY, JSON.stringify({ ...session, token: 'curto' }));
    expect(loadShopperSession()).toBeNull();
    localStorage.setItem(SHARE_SESSION_KEY, '{oops');
    expect(loadShopperSession()).toBeNull();
  });
});

describe('servidor do comprador → mesma fila do dono', () => {
  it('read vira um retrato de UMA lista; formato estranho = null', () => {
    const mapped = snapshotFromRead({
      list: { id: 'L', name: 'Mês', limitCents: 5000, marketName: 'Central' },
      sections: [{ id: 'S', name: 'Limpeza', position: 0 }],
      items: [{ id: 'I', sectionId: 'S', name: 'Sabão', quantity: '1.5', unit: 'kg', priceCents: 990, checked: true, position: 1, updatedAt: 'x' }, 'lixo'],
      expiresAt: '2026-12-27T00:00:00Z',
    });
    expect(mapped?.meta).toEqual({ marketName: 'Central', expiresAt: '2026-12-27T00:00:00Z' });
    expect(mapped?.snapshot.lists).toMatchObject([{ id: 'L', name: 'Mês', limitCents: 5000, marketId: null }]);
    expect(mapped?.snapshot.items).toMatchObject([{ id: 'I', listId: 'L', sectionId: 'S', quantity: 1.5, unit: 'kg', priceCents: 990, checked: true, deletedAt: null }]);
    expect(snapshotFromRead({ list: null })).toBeNull();
  });

  it('erros da função viram o mesmo SendResult (QA-17/26/28); share_expired encerra', () => {
    expect(sendResultFromShare({ kind: 'ok', data: { applied: 1 } })).toEqual({ kind: 'ok' });
    expect(sendResultFromShare({ kind: 'network' })).toEqual({ kind: 'network' });
    expect(sendResultFromShare({ kind: 'error', status: 410, code: 'share_expired', message: '', opIndex: null })).toBe('expired');
    expect(sendResultFromShare({ kind: 'error', status: 404, code: 'not_found', message: 'Item não encontrado.', opIndex: 2 })).toEqual({
      kind: 'rejected',
      code: 'not_found',
      message: 'Item não encontrado.',
      opIndex: 2,
    });
    expect(sendResultFromShare({ kind: 'error', status: 403, code: 'forbidden', message: 'x', opIndex: 0 })).toMatchObject({ kind: 'rejected', opIndex: 0 });
    expect(sendResultFromShare({ kind: 'error', status: 429, code: 'rate_limited', message: 'x', opIndex: null })).toMatchObject({ kind: 'retry', code: 'rate_limited' });
    expect(sendResultFromShare({ kind: 'error', status: 500, code: 'internal', message: 'x', opIndex: null })).toMatchObject({ kind: 'retry' });
    expect(sendResultFromShare({ kind: 'bad', status: 413 })).toEqual({ kind: 'bad_request', status: 413 });
    expect(sendResultFromShare({ kind: 'bad', status: 502 })).toMatchObject({ kind: 'retry' });
  });
});
