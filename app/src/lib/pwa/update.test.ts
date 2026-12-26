import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeListsBackend } from '../../test/render';
import { ListsStore, QUEUE_KEY } from '../lists/store';
import { pendingChanges, registerPendingSender, sendAllPending } from './pending';
import { applyUpdate, clearAppCaches, compareVersions, fetchPublishedVersion, type UpdateDeps } from './update';

/** Cache Storage falso: só nomes. */
function fakeCaches(names: string[]) {
  const store = new Set(names);
  return {
    names: store,
    keys: vi.fn(async () => [...store]),
    delete: vi.fn(async (name: string) => store.delete(name)),
  } as unknown as CacheStorage & { names: Set<string>; delete: ReturnType<typeof vi.fn> };
}

function deps(over: Partial<UpdateDeps> = {}): UpdateDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    pendingChanges: () => 0,
    sendPending: vi.fn(async () => {
      calls.push('send');
      return 0;
    }),
    online: () => true,
    activateWaiting: vi.fn(async () => {
      calls.push('activate');
      return true;
    }),
    clearCaches: vi.fn(async (mode) => {
      calls.push(`clear:${mode}`);
    }),
    unregister: vi.fn(async () => {
      calls.push('unregister');
    }),
    reload: vi.fn(() => {
      calls.push('reload');
    }),
    ...over,
  };
}

describe('versões', () => {
  it('compara por número, não por texto', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.0', '1.2.1')).toBeLessThan(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBeGreaterThan(0);
  });

  it('lê /version.json sem cache e recusa respostas estranhas', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ version: '1.3.0' })));
    await expect(fetchPublishedVersion(fetchOk as unknown as typeof fetch)).resolves.toBe('1.3.0');
    const [url, init] = fetchOk.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/^\/version\.json\?t=\d+$/);
    expect(init.cache).toBe('no-store');

    const bad = async (body: string, status = 200) => fetchPublishedVersion((async () => new Response(body, { status })) as unknown as typeof fetch);
    await expect(bad(JSON.stringify({ version: '<script>' }))).resolves.toBeNull();
    await expect(bad('<!doctype html>')).resolves.toBeNull(); // fallback SPA devolvendo o index.html
    await expect(bad('{}', 404)).resolves.toBeNull();
    await expect(fetchPublishedVersion((async () => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch)).resolves.toBeNull();
  });
});

describe('limpeza do Cache Storage', () => {
  const all = ['workbox-precache-v2-https://app/', 'workbox-runtime-https://app/', 'equilibrio-merk-data-v1', 'velho-cache'];

  it('com SW novo ativo: apaga tudo, menos o precache novo e os dados do usuário', async () => {
    const caches = fakeCaches(all);
    await expect(clearAppCaches('keep-precache', caches)).resolves.toEqual(['workbox-runtime-https://app/', 'velho-cache']);
    expect([...caches.names]).toEqual(['workbox-precache-v2-https://app/', 'equilibrio-merk-data-v1']);
  });

  it('sem SW novo (rede de segurança): apaga também o precache; dados do usuário ficam', async () => {
    const caches = fakeCaches(all);
    await clearAppCaches('all', caches);
    expect([...caches.names]).toEqual(['equilibrio-merk-data-v1']);
  });

  it('sem Cache Storage não faz nada', async () => {
    await expect(clearAppCaches('all', undefined)).resolves.toEqual([]);
  });
});

describe('OK, atualizar (applyUpdate)', () => {
  it('ordem: ativa o SW novo → limpa caches (menos o precache) → recarrega', async () => {
    const d = deps();
    await applyUpdate(d);
    expect(d.calls).toEqual(['activate', 'clear:keep-precache', 'reload']);
  });

  it('fila pendente: envia antes de tudo e só depois recarrega', async () => {
    let release!: () => void;
    const sent = new Promise<void>((resolve) => (release = resolve));
    const statuses: [string, number][] = [];
    let left = 3;
    const d = deps({
      pendingChanges: () => left,
      sendPending: vi.fn(async () => {
        await sent;
        left = 0;
        return 0;
      }),
      onStatus: (s, n) => statuses.push([s, n]),
    });
    const running = applyUpdate(d);
    await Promise.resolve();
    expect(statuses).toEqual([['sending', 3]]);
    expect(d.reload).not.toHaveBeenCalled();
    expect(d.activateWaiting).not.toHaveBeenCalled();
    release();
    await running;
    expect(d.sendPending).toHaveBeenCalledWith(10_000);
    expect(statuses).toEqual([
      ['sending', 3],
      ['updating', 0],
    ]);
    expect(d.reload).toHaveBeenCalledTimes(1);
  });

  it('sem internet não tenta enviar (a fila fica guardada) e não apaga o precache', async () => {
    const d = deps({ pendingChanges: () => 2, online: () => false, activateWaiting: vi.fn(async () => false) });
    await applyUpdate(d);
    expect(d.sendPending).not.toHaveBeenCalled();
    expect(d.calls).toEqual(['reload']);
  });

  it('sem SW novo e com internet: Ctrl+F5 de verdade (apaga caches, desregistra, recarrega)', async () => {
    const d = deps({ activateWaiting: vi.fn(async () => false) });
    await applyUpdate(d);
    expect(d.calls).toEqual(['clear:all', 'unregister', 'reload']);
  });

  it('falhas no meio do caminho não impedem o reload', async () => {
    const boom = async () => Promise.reject(new Error('x'));
    const d = deps({ pendingChanges: () => 1, sendPending: boom, activateWaiting: vi.fn(async () => false), clearCaches: boom, unregister: boom });
    await applyUpdate(d);
    expect(d.reload).toHaveBeenCalledTimes(1);
  });

  it('nunca toca no localStorage (sessão e fila offline sobrevivem)', async () => {
    localStorage.setItem(QUEUE_KEY, JSON.stringify({ owner: 'ana', data: [{ op: 'item.delete', id: 'x' }] }));
    localStorage.setItem('sb-sessao', 'token');
    const before = { ...localStorage };
    const caches = fakeCaches(['workbox-precache-v2-a', 'workbox-runtime-a']);
    await applyUpdate(deps({ clearCaches: (mode) => clearAppCaches(mode, caches) }));
    expect({ ...localStorage }).toEqual(before);
  });
});

describe('registro das filas offline', () => {
  afterEach(() => vi.useRealTimers());

  it('soma as pendências e envia todas com prazo', async () => {
    const a = { pendingCount: 2, sendPendingNow: vi.fn(async () => 0) };
    const b = { pendingCount: 0, sendPendingNow: vi.fn(async () => 0) };
    const c = { pendingCount: 1, sendPendingNow: vi.fn(async () => Promise.reject(new Error('rede'))) };
    const off = [a, b, c].map(registerPendingSender);
    expect(pendingChanges()).toBe(3);
    await expect(sendAllPending(5000)).resolves.toBe(1); // c falhou: 1 continua guardada
    expect(a.sendPendingNow).toHaveBeenCalledWith(5000);
    expect(b.sendPendingNow).not.toHaveBeenCalled();
    off.forEach((f) => f());
    expect(pendingChanges()).toBe(0);
  });

  it('a loja das listas entra no registro ao ligar e sai ao desligar', () => {
    const store = new ListsStore({ userId: 'u1', username: 'ana' }, new FakeListsBackend());
    store.start();
    store.mutate([{ op: 'list.create', id: '62000000-0000-4000-8000-000000000001', name: 'Feira' }]);
    expect(pendingChanges()).toBe(1);
    store.stop();
    expect(pendingChanges()).toBe(0);
  });
});
