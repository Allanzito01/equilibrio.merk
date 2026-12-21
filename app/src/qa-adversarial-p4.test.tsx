// Testes ADVERSARIAIS das telas da Parte 4 (link compartilhado), v0.8.2.
// Relatório: docs/reviews/p4.md, seção "Telas (v0.8.2)". Achado aberto = it.fails com o id.
//
// Diferente dos testes do Dev App (que trocam o cliente da função `share` por um dublê), aqui o
// cliente é o DE VERDADE (lib/share/client.ts) e só o `fetch` é trocado: ele responde com a
// função `share` simulada (api-mock), para conferir URL, cabeçalhos, corpo e o que sai do aparelho.
//
// ADV-S1  código no fragmento: barra, histórico, aparelho, console
// ADV-S2  cliente da função share: só a chave anônima, sem cookies, cache nem Referer
// ADV-S3  sessão do comprador x conta logada no mesmo aparelho (o dono abrindo o próprio link)
// ADV-S4  sair, sessão morta e link novo: o que acontece com a fila
// ADV-S5  fila do comprador: 400 fora do envelope (QA-26/28) e erros da função
// ADV-S6  isolamento visual: rotas do dono sem conta; nada do histórico do dono na tela do link
// ADV-S7  XSS e bidi: nome, sublista, apelido, mercado e avisos
// ADV-S8  mock ≡ banco nas superfícies share
// ADV-S9  atualização a cada 10 s: para quando sai da tela ou o link morre
// ADV-S10 o texto do aviso é idêntico ao dos Avisos §5
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { comparePath, listPath, purchasePath } from './lib/access';
import { mockApplyListOps, mockShareCall } from './lib/api-mock';
import type { ListsSnapshot } from './lib/api-types';
import { emptySnapshot } from './lib/lists/ops';
import { CACHE_KEY, ListsStore, PRICES_KEY, QUEUE_KEY } from './lib/lists/store';
import { ANA_ID, loadDb, resetMockDb, saveDb, SAMPLE_LIST_ID, SAMPLE_SHARE_CODE, setMockSessionUserId } from './lib/mock-store';
import { createShopperBackend } from './lib/share/backend';
import { captureShareCode, forgetShareCode, peekShareCode, SHARE_SESSION_KEY, SHOPPER_KEYS } from './lib/share/session';
import { ANA, FakeListsBackend, renderApp } from './test/render';

const SUPABASE_URL = 'https://projeto.supabase.co';
const ANON = 'chave-anonima-publica';
vi.mock('./lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/supabase')>()),
  readSupabaseConfig: () => ({ url: SUPABASE_URL, anonKey: ANON }),
}));

type Sent = { url: string; init: RequestInit; body: Record<string, unknown> };
const sent: Sent[] = [];
/** Resposta especial para um corpo (ex.: 400 fora do envelope); undefined = função simulada. */
let hook: ((body: Record<string, unknown>) => Response | undefined) | null = null;
/** Atraso (ms) por ação da função share, para simular servidor lento (re-verificação v0.8.4). */
let slow: Record<string, number> = {};
const MOCK_DB_KEY = 'equilibrio-merk-mock-db';

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}
const reads = () => sent.filter((s) => s.body.action === 'read').length;
/** Tudo o que o aparelho guarda, menos o "banco" simulado (que, só no simulado, tem o código). */
const deviceDump = () =>
  JSON.stringify([
    Object.entries({ ...localStorage }).filter(([k]) => k !== MOCK_DB_KEY),
    Object.entries({ ...sessionStorage }),
  ]);

let consoleText = '';
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetShareCode();
  resetMockDb();
  sent.length = 0;
  hook = null;
  slow = {};
  consoleText = '';
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      consoleText += `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    });
  }
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    sent.push({ url: String(url), init, body });
    const wait = slow[String(body.action)];
    if (wait) await new Promise((r) => setTimeout(r, wait));
    const special = hook?.(body);
    if (special) return special;
    const r = await mockShareCall(body);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setOnline(true);
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

function openLink(code: string = SAMPLE_SHARE_CODE, opts: Parameters<typeof renderApp>[1] = {}) {
  window.history.replaceState(null, '', `/compartilhada#c=${code}`);
  captureShareCode();
  return renderApp('/compartilhada', opts);
}
async function accept(nickname?: string) {
  await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
  if (nickname) fireEvent.change(screen.getByLabelText('Apelido (opcional)'), { target: { value: nickname } });
  await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
  await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
  await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
}
const sessionToken = () => (JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as { token?: string }).token ?? '';
/** Ana gera um link novo de uma lista nova (para o "link novo" do comprador). */
function anaNewLink(): { listId: string; code: string } {
  setMockSessionUserId(ANA_ID);
  const listId = crypto.randomUUID();
  expect(mockApplyListOps([{ op: 'list.create', id: listId, name: 'Outra lista', limitCents: null } as never])).toMatchObject({ ok: true });
  const r = mockApplyListOps([{ op: 'share.create', id: crypto.randomUUID(), listId } as never]) as { shareCode?: string };
  setMockSessionUserId(null);
  return { listId, code: r.shareCode ?? '' };
}
const itemByName = (name: string) => loadDb().lists[ANA_ID]?.items.find((i) => i.name === name);

// ===========================================================================
describe('ADV-S1 · código no fragmento #c=', () => {
  it('sai da barra com replaceState (sem entrada nova no histórico) e nunca vai para o aparelho, o console ou outra requisição', async () => {
    const before = window.history.length;
    window.history.replaceState(null, '', `/compartilhada?x=1#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    expect(window.location.href).not.toContain('#');
    expect(window.location.search).toBe('?x=1');
    expect(window.history.length).toBe(before);
    renderApp('/compartilhada');
    await accept('Bia');
    const token = sessionToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(itemByName('Ovos')?.checked).toBe(true), { timeout: 4000 });
    expect(peekShareCode()).toBeNull(); // usado e esquecido
    expect(deviceDump()).not.toContain(SAMPLE_SHARE_CODE);
    expect(consoleText).not.toContain(SAMPLE_SHARE_CODE);
    expect(consoleText).not.toContain(token);
    // Só o `open` leva o código; nenhuma requisição leva código na URL.
    expect(sent.filter((s) => JSON.stringify(s.body).includes(SAMPLE_SHARE_CODE)).map((s) => s.body.action)).toEqual(['open']);
    for (const s of sent) expect(s.url).toBe(`${SUPABASE_URL}/functions/v1/share`);
    expect(document.body.innerHTML).not.toContain(SAMPLE_SHARE_CODE);
  });

  it('link com erro (cancelado) também não deixa o código no aparelho nem no console', async () => {
    setMockSessionUserId(ANA_ID);
    mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never]);
    setMockSessionUserId(null);
    openLink();
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    expect(await screen.findByText('Este link não vale mais')).toBeInTheDocument();
    expect(peekShareCode()).toBeNull();
    expect(deviceDump()).not.toContain(SAMPLE_SHARE_CODE);
    expect(consoleText).not.toContain(SAMPLE_SHARE_CODE);
  });

  it('[QA-42] /compartilhada/#c=… (com barra no fim, que o roteador aceita) também tira o código da barra e abre o aviso', async () => {
    const replaced: string[] = [];
    const hist = { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void replaced.push(String(url)) };
    captureShareCode({ pathname: '/compartilhada/', search: '', hash: `#c=${SAMPLE_SHARE_CODE}` }, hist);
    expect(replaced).toEqual(['/compartilhada/']);
    expect(peekShareCode()).toBe(SAMPLE_SHARE_CODE);
  });

  it('[QA-42] na tela: com a barra no fim (e com ?x=1), o código sai da barra e o aviso abre', async () => {
    for (const path of ['/compartilhada/', '/compartilhada/?x=1']) {
      cleanup();
      forgetShareCode();
      window.history.replaceState(null, '', `${path}#c=${SAMPLE_SHARE_CODE}`);
      captureShareCode();
      expect(window.location.hash).toBe('');
      expect(window.location.href).not.toContain(SAMPLE_SHARE_CODE);
      expect(window.location.search).toBe(path.includes('?') ? '?x=1' : '');
      renderApp(path);
      expect(await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' })).toBeInTheDocument();
      expect(peekShareCode()).toBe(SAMPLE_SHARE_CODE);
    }
  });

  it('painel do dono: o código só aparece depois de gerar, some ao fechar e ao sair da tela, e não vai para o aparelho', async () => {
    const lists = new FakeListsBackend(ownerSnapshot());
    const { unmount } = renderApp(listPath(L), { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Compartilhar' }));
    const panel = screen.getByRole('region', { name: 'Compartilhar a lista' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Gerar link' }));
    const url = ((await within(panel).findByLabelText('Link da lista')) as HTMLInputElement).value;
    const code = url.split('#c=')[1] ?? '';
    expect(code).toHaveLength(43);
    expect(deviceDump()).not.toContain(code);
    expect(consoleText).not.toContain(code);
    await userEvent.click(screen.getByRole('button', { name: 'Fechar compartilhamento' }));
    await userEvent.click(screen.getByRole('button', { name: 'Compartilhar' }));
    expect(screen.queryByLabelText('Link da lista')).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain(code);
    unmount();
    renderApp(listPath(L), { profile: ANA, lists });
    await userEvent.click(await screen.findByRole('button', { name: 'Compartilhar' }));
    expect(screen.queryByLabelText('Link da lista')).not.toBeInTheDocument();
    expect(screen.getByTestId('share-status')).toHaveTextContent('Link ativo');
    expect(deviceDump()).not.toContain(code);
  });
});

// ===========================================================================
describe('ADV-S2 · cliente da função share', () => {
  it('só a chave anônima (nunca o JWT da conta), sem cookies, sem cache, sem Referer, mesmo com o dono logado no aparelho', async () => {
    openLink(SAMPLE_SHARE_CODE, { profile: ANA, lists: new FakeListsBackend(ownerSnapshot()) });
    await accept();
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(sent.some((s) => s.body.action === 'ops')).toBe(true), { timeout: 4000 });
    expect(new Set(sent.map((s) => s.body.action))).toEqual(new Set(['open', 'read', 'ops']));
    for (const s of sent) {
      expect(s.init.method).toBe('POST');
      expect(s.init.credentials).toBe('omit');
      expect(s.init.cache).toBe('no-store');
      expect(s.init.referrerPolicy).toBe('no-referrer');
      const headers = s.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe(`Bearer ${ANON}`);
      expect(headers.apikey).toBe(ANON);
      expect(Object.keys(headers).sort()).toEqual(['Authorization', 'Content-Type', 'apikey']);
    }
    // O cliente nem importa o supabase-js da conta (não tem como pegar o JWT).
    const src = readFileSync(join(__dirname, 'lib/share/client.ts'), 'utf8');
    expect(src).not.toMatch(/getSupabase|auth\.getSession|access_token/);
  });

  it('index.html e _headers: no-referrer e CSP sem terceiros (o fragmento nunca vai no Referer, mas a rota não carrega nada de fora)', () => {
    const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
    expect(html).toMatch(/<meta name="referrer" content="no-referrer" \/>/);
    const headers = readFileSync(join(__dirname, '..', 'public', '_headers'), 'utf8');
    expect(headers).toMatch(/Referrer-Policy: no-referrer/);
    expect(headers).toMatch(/script-src 'self';/);
    expect(headers).toMatch(/connect-src 'self'/);
    expect(html).not.toMatch(/<script[^>]+src="https?:/);
  });
});

// ===========================================================================
const id = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
function ownerSnapshot(): ListsSnapshot {
  const at = '2026-12-20T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    items: [{ ...row, id: id(2), listId: L, sectionId: null, name: 'Arroz', quantity: 1, unit: 'pacote', priceCents: null, checked: false, position: 0 }],
    markets: [{ id: id(5), name: 'Atacadão do Dono', note: null, position: 0, createdAt: at, updatedAt: at }],
    pricePoints: [
      { id: id(6), purchaseId: id(7), marketId: id(5), marketName: 'Atacadão do Dono', name: 'Arroz 5 kg', nameKey: 'arroz 5 kg', unit: 'pacote', baseUnit: 'pacote', quantity: 1, unitPriceCents: 2190, boughtAt: at },
      { id: id(8), purchaseId: id(7), marketId: id(5), marketName: 'Atacadão do Dono', name: 'Ovos', nameKey: 'ovos', unit: 'duzia', baseUnit: 'duzia', quantity: 1, unitPriceCents: 999, boughtAt: at },
    ],
  } as ListsSnapshot;
}

describe('ADV-S3 · sessão do comprador x conta logada no mesmo aparelho', () => {
  it('o dono abrindo o próprio link: fila, cache e preços da conta ficam intactos; nada do comprador vai para o servidor da conta; sem último preço nem sugestões do dono', async () => {
    const ownerQueue = JSON.stringify({ v: 2, owner: 'username:ana', data: [] });
    localStorage.setItem(QUEUE_KEY, ownerQueue);
    // Cache de preços da CONTA para a lista do link (o dono já comprou Ovos por R$ 9,99).
    const ownerPrices = JSON.stringify({ v: 2, owner: 'username:ana', keptAt: Date.now(), data: { [SAMPLE_LIST_ID]: { at: new Date().toISOString(), rows: [{ nameKey: 'ovos', baseUnit: 'duzia', last: { unitPriceCents: 999 } }] } } });
    localStorage.setItem(PRICES_KEY, ownerPrices);
    const lists = new FakeListsBackend(ownerSnapshot());
    openLink(SAMPLE_SHARE_CODE, { profile: ANA, lists });
    await accept('Dona');
    const owner = () => [localStorage.getItem(QUEUE_KEY), localStorage.getItem(PRICES_KEY), localStorage.getItem(CACHE_KEY)];
    const ownerBefore = owner();
    await userEvent.click(screen.getByRole('button', { name: 'Editar Ovos' }));
    expect(screen.queryByRole('group', { name: 'Último preço pago' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Último:/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('combobox', { name: 'Adicionar item' }), 'Arr');
    await new Promise((r) => setTimeout(r, 400));
    expect(document.querySelectorAll('[role="listbox"] [role="option"]')).toHaveLength(0); // sem sugestões do histórico do dono
    expect(lists.suggestCalls).toEqual([]);
    expect(lists.summaryCalls).toEqual([]);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(itemByName('Ovos')?.shopperNickname).toBe('Dona'), { timeout: 4000 });
    expect(lists.sent).toEqual([]); // nada pela RPC da conta
    expect(owner()).toEqual(ownerBefore);
    expect(JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '{}').data).toEqual([]);
    // E a sessão do link está na chave própria, com cache e fila próprios.
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toContain('"nickname":"Dona"');
    expect(localStorage.getItem(SHOPPER_KEYS.cache)).toContain('Compra do mês');
    expect(localStorage.getItem(CACHE_KEY) ?? '').not.toContain('Compra do mês');
  });
});

// ===========================================================================
describe('ADV-S4 · sair, sessão morta e link novo', () => {
  it('"Sair desta lista" sem internet: apaga a sessão e a fila do aparelho, mas a vaga fica ocupada no servidor até o link morrer', async () => {
    openLink();
    await accept('Bia');
    setOnline(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Sair desta lista' }));
    expect(screen.getByText(/1 alteração ainda não foi enviada e será descartada/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sim, sair desta lista' }));
    expect(await screen.findByText('Você saiu desta lista')).toBeInTheDocument();
    for (const k of [SHARE_SESSION_KEY, SHOPPER_KEYS.cache, SHOPPER_KEYS.queue, SHOPPER_KEYS.prices]) expect(localStorage.getItem(k)).toBeNull();
    expect(loadDb().shareSessions).toHaveLength(2); // Maria + a sessão que não conseguiu sair
    expect(itemByName('Ovos')?.checked).toBe(false);
  });

  it('a sessão morre com o link aberto (dono cancela): a releitura de 10 s encerra, apaga a fila e para de ler', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    openLink();
    await accept();
    setMockSessionUserId(ANA_ID);
    mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never]);
    setMockSessionUserId(null);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(await screen.findByText('Este link não vale mais')).toBeInTheDocument();
    expect(localStorage.getItem(SHARE_SESSION_KEY)).toBeNull();
    const n = reads();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(reads()).toBe(n);
  });

  it('[QA-43] abrir um link NOVO com alterações ainda não enviadas do link anterior: avisa (ou envia antes) — não descarta calado', async () => {
    openLink();
    await accept('Bia');
    setOnline(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(localStorage.getItem(SHOPPER_KEYS.queue)).toContain('item.update'));
    const fresh = anaNewLink();
    // Cola o link novo na mesma aba (hashchange), ainda sem internet; depois a internet volta.
    window.history.replaceState(null, '', `/compartilhada#c=${fresh.code}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    setOnline(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 });
    const warned = screen.queryAllByText(/descartad|não foi enviada|não foram enviadas/).length > 0;
    const delivered = itemByName('Ovos')?.checked === true;
    expect(warned || delivered).toBe(true);
  });

  it('[QA-43] sessão que venceu com o app fechado e alterações na fila: a tela diz quantas foram descartadas', async () => {
    openLink();
    await accept('Bia');
    setOnline(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(localStorage.getItem(SHOPPER_KEYS.queue)).toContain('item.update'));
    cleanup();
    const s = JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as Record<string, unknown>;
    localStorage.setItem(SHARE_SESSION_KEY, JSON.stringify({ ...s, expiresAt: new Date(Date.now() - 1000).toISOString() }));
    setOnline(true);
    renderApp('/compartilhada');
    expect(await screen.findByText('Este link não vale mais')).toBeInTheDocument();
    expect(localStorage.getItem(SHOPPER_KEYS.queue)).toBeNull();
    expect(screen.getByText(/descartad/)).toBeInTheDocument();
  });
});

// ===========================================================================
describe('ADV-S5 · fila do comprador', () => {
  async function shopperStore() {
    const r = await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true });
    const token = (r.body as { data: { sessionToken: string } }).data.sessionToken;
    let expired = 0;
    const store = new ListsStore('shopper:teste', createShopperBackend(token, { onExpired: () => void (expired += 1), onMeta: () => undefined }), undefined, { keys: SHOPPER_KEYS });
    await store.refresh();
    return { store, token, expired: () => expired };
  }
  const create = (name: string) => ({ op: 'item.create', id: crypto.randomUUID(), listId: SAMPLE_LIST_ID, name, quantity: 1, unit: 'un' }) as never;

  it('400 fora do envelope (gateway) numa op no meio: as outras chegam, só ela sai com aviso; chamar sync de novo não repete', async () => {
    hook = (b) => (b.action === 'ops' && JSON.stringify(b.ops).includes('VENENO') ? new Response('<html>413/400</html>', { status: 400 }) : undefined);
    const { store } = await shopperStore();
    for (const n of ['Antes', 'VENENO', 'Depois']) expect(store.mutate([create(n)]).ok).toBe(true);
    for (let i = 0; i < 4; i++) await store.flush();
    expect(itemByName('Antes')).toBeTruthy();
    expect(itemByName('Depois')).toBeTruthy();
    expect(itemByName('VENENO')).toBeUndefined();
    expect(store.pendingCount).toBe(0);
    expect(store.getState().notices.map((x) => x.text).join(' ')).toMatch(/não pôde ser salva/);
    store.stop();
  });

  it('servidor que responde SEMPRE 400 fora do envelope: nada é descartado (a fila fica)', async () => {
    hook = (b) => (b.action === 'ops' ? new Response('erro', { status: 400 }) : undefined);
    const { store } = await shopperStore();
    for (const n of ['Um', 'Dois', 'Tres']) store.mutate([create(n)]);
    for (let i = 0; i < 3; i++) await store.flush();
    expect(store.pendingCount).toBe(3);
    store.stop();
  });

  it('erros da função: rate_limited guarda; not_found/limit_reached/forbidden com opIndex descartam só a op; share_expired encerra', async () => {
    const { store, expired } = await shopperStore();
    hook = (b) => (b.action === 'ops' ? new Response(JSON.stringify({ ok: false, error: { code: 'rate_limited', message: 'x', opIndex: null } }), { status: 429 }) : undefined);
    store.mutate([create('Espera')]);
    await store.flush();
    expect(store.pendingCount).toBe(1);
    hook = null;
    store.mutate([{ op: 'item.update', id: crypto.randomUUID(), checked: true } as never]);
    await store.sync(); // envio explícito: passa por cima da janela do rate_limited
    expect(itemByName('Espera')).toBeTruthy();
    expect(store.pendingCount).toBe(0);
    setMockSessionUserId(ANA_ID);
    mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never]);
    setMockSessionUserId(null);
    store.mutate([create('Tarde demais')]);
    await store.sync();
    expect(expired()).toBeGreaterThan(0);
    expect(itemByName('Tarde demais')).toBeUndefined();
    store.stop();
  });
});

// ===========================================================================
describe('ADV-S6 · isolamento visual', () => {
  it('com uma sessão de comprador no aparelho e sem conta, as rotas do dono levam ao login e não mostram nada da lista', async () => {
    openLink();
    await accept();
    for (const path of ['/', '/historico', '/mercados', '/lixeira', listPath(SAMPLE_LIST_ID), comparePath(SAMPLE_LIST_ID), purchasePath('40000000-0000-4000-8000-000000000001'), '/conta']) {
      cleanup();
      renderApp(path);
      await waitFor(() => expect(window.location.pathname).toBe('/entrar'), { timeout: 3000 });
      expect(document.body.textContent).not.toMatch(/Compra do mês|Arroz 5 kg|Mercado Bom Preço/);
    }
  });

  it('a tela do link não tem caminho para histórico, mercados, comparar, lixeira ou outras listas; o read não traz nada disso', async () => {
    openLink();
    await accept();
    const links = [...document.querySelectorAll('a')];
    const internal = links.map((a) => a.getAttribute('href') ?? '').filter((h) => !/^https?:/.test(h));
    expect(internal.filter((h) => !['#conteudo', '/fale-conosco', '/termos', '/politica'].includes(h))).toEqual([]);
    // link externo (rodapé): nova aba sem opener nem Referer
    for (const a of links.filter((x) => /^https?:/.test(x.getAttribute('href') ?? ''))) expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(document.body.textContent).not.toMatch(/Feira de sábado|Tomate|Histórico|Meus mercados|Lixeira|Comparar/);
    const readBody = sent.find((s) => s.body.action === 'read');
    expect(readBody).toBeTruthy();
    const r = await mockShareCall({ action: 'read', sessionToken: sessionToken() });
    expect(Object.keys((r.body as { data: object }).data).sort()).toEqual(['expiresAt', 'items', 'list', 'sections']);
    expect(JSON.stringify(r.body)).not.toMatch(/purchases|pricePoints|markets|Feira|shopper|ownerId/);
  });
});

// ===========================================================================
describe('ADV-S7 · XSS e bidi', () => {
  const XSS = '<img src=x onerror="window.__xss=1">';
  it('nome de item, sublista, lista e mercado com HTML viram texto na tela do comprador; nomes isolados', async () => {
    const db = loadDb();
    const s = db.lists[ANA_ID];
    if (!s) throw new Error('sem dados');
    s.items = s.items.map((i) => (i.name === 'Esponja' ? { ...i, name: `${XSS}\u202e` } : i));
    s.sections = s.sections.map((x) => (x.name === 'Limpeza' ? { ...x, name: '<script>window.__xss=2</script>' } : x));
    s.markets = (s.markets ?? []).map((m) => ({ ...m, name: '<b>Mercado</b>\u202e' }));
    saveDb(db);
    openLink();
    await accept();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect(document.querySelector('main script, main b')).toBeNull();
    expect((window as { __xss?: number }).__xss).toBeUndefined();
    expect(screen.getByRole('checkbox', { name: new RegExp('<img src=x') })).toBeInTheDocument();
    const name = [...document.querySelectorAll('.item__name bdi')].find((b) => b.textContent?.startsWith('<img'));
    expect(name?.textContent).toBe(`${XSS}\u202e`);
    expect(screen.getByTestId('shared-market').querySelector('bdi')?.textContent).toBe('<b>Mercado</b>\u202e');
    expect([...document.querySelectorAll('.sublist bdi')].map((b) => b.textContent)).toContain('<script>window.__xss=2</script>');
    // Aviso de "foi para a lixeira": nome isolado (FSI…PDI) no texto do status.
    await userEvent.click(screen.getByRole('button', { name: new RegExp('^Editar <img') }));
    await userEvent.click(screen.getByRole('button', { name: 'Apagar item' }));
    await waitFor(() => expect(document.body.textContent).toContain(`"\u2068${XSS}\u202e\u2069" foi para a lixeira.`));
  });

  it('dono: apelido com HTML e marcas de direção aparece literal e isolado no "alterado por" e na lista de aparelhos', async () => {
    const lists = new FakeListsBackend(ownerSnapshot());
    lists.snapshot = { ...lists.snapshot, items: lists.snapshot.items.map((i) => ({ ...i, shopperMarked: true, shopperNickname: `${XSS}` })) };
    const now = new Date().toISOString();
    lists.share = { id: id(9), status: 'active', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now, cancelledAt: null, expiredAt: null, sessions: 1, devices: [{ nickname: 'Ana\u202eairaM', createdAt: now, lastSeenAt: now }] };
    renderApp(listPath(L), { profile: ANA, lists });
    const [mark] = await screen.findAllByTestId('shopper-mark');
    expect(mark?.textContent).toBe(`alterado por ${XSS}`);
    expect(mark?.querySelector('bdi')?.textContent).toBe(XSS);
    expect(document.querySelector('img[src="x"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Compartilhar' }));
    const dev = screen.getByText('Ana\u202eairaM');
    expect(dev.tagName).toBe('BDI');
  });
});

// ===========================================================================
describe('ADV-S8 · mock ≡ banco (superfícies share)', () => {
  async function token() {
    const r = await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true });
    return (r.body as { data: { sessionToken: string } }).data.sessionToken;
  }
  const ops = async (t: string, list: unknown[]) => mockShareCall({ action: 'ops', sessionToken: t, ops: list });

  it('limites: 5 aparelhos (409 share_full), 20 links por dia (limit_reached, o 21º não cancela o ativo), 410 igual para código ruim', async () => {
    for (let i = 0; i < 4; i++) expect((await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true })).status).toBe(200);
    const sixth = await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, accept18: true, acceptTerms: true });
    expect([sixth.status, (sixth.body as { error: { code: string } }).error.code]).toEqual([409, 'share_full']);
    const bad = await Promise.all(['A'.repeat(43), 'curto', null, 42].map((code) => mockShareCall({ action: 'open', code, accept18: true, acceptTerms: true })));
    for (const b of bad) expect([b.status, b.body]).toEqual([410, { ok: false, error: { code: 'share_expired', message: 'Este link não vale mais.' } }]);
    setMockSessionUserId(ANA_ID);
    const listId = crypto.randomUUID();
    mockApplyListOps([{ op: 'list.create', id: listId, name: 'Vinte', limitCents: null } as never]);
    let last: unknown;
    // a "ana" já tem 1 link de hoje (o de exemplo): mais 19 = 20
    for (let i = 0; i < 19; i++) last = mockApplyListOps([{ op: 'share.create', id: crypto.randomUUID(), listId } as never]);
    expect(last).toMatchObject({ ok: true });
    const r21 = mockApplyListOps([{ op: 'share.create', id: crypto.randomUUID(), listId } as never]);
    expect(r21).toEqual({ ok: false, error: { code: 'limit_reached', message: 'Você já gerou 20 links hoje. Tente de novo amanhã.', opIndex: 0 } });
    expect(loadDb().shareLinks?.filter((l) => l.listId === listId && l.status === 'active')).toHaveLength(1);
    setMockSessionUserId(null);
  });

  it('ops do comprador: fora do D4 → forbidden com opIndex; position → invalid_input; item de outra lista → not_found', async () => {
    const t = await token();
    const tomato = loadDb().lists[ANA_ID]?.items.find((i) => i.name === 'Tomate');
    const arroz = itemByName('Arroz 5 kg');
    const cases: [unknown[], number, string][] = [
      [[{ op: 'item.update', id: arroz?.id, checked: true }, { op: 'trash.empty' }], 403, 'forbidden'],
      [[{ op: 'item.update', id: arroz?.id, position: 0 }], 400, 'invalid_input'],
      [[{ op: 'item.update', id: tomato?.id, checked: true }], 404, 'not_found'],
      [[{ op: 'item.create', id: crypto.randomUUID(), listId: tomato?.listId, name: 'x', quantity: 1, unit: 'un' }], 404, 'not_found'],
      [[{ op: 'item.create', id: tomato?.id, listId: SAMPLE_LIST_ID, name: 'x', quantity: 1, unit: 'un' }], 403, 'forbidden'],
    ];
    for (const [list, status, code] of cases) {
      const r = await ops(t, list);
      expect([r.status, (r.body as { error?: { code: string } }).error?.code]).toEqual([status, code]);
    }
    expect(itemByName('Arroz 5 kg')?.checked).toBe(true); // semente: já marcado; nada mudou
    expect(loadDb().lists[ANA_ID]?.items.find((i) => i.name === 'Tomate')?.checked).toBe(false);
  });

  it('[QA-44] sublista de OUTRA lista da mesma dona no item.create/item.update do comprador → not_found (como o banco)', async () => {
    setMockSessionUserId(ANA_ID);
    const L2 = '30000000-0000-4000-8000-000000000002';
    const foreignSection = crypto.randomUUID();
    expect(mockApplyListOps([{ op: 'section.create', id: foreignSection, listId: L2, name: 'Da feira' } as never])).toMatchObject({ ok: true });
    setMockSessionUserId(null);
    const t = await token();
    const r1 = await ops(t, [{ op: 'item.create', id: crypto.randomUUID(), listId: SAMPLE_LIST_ID, sectionId: foreignSection, name: 'Cruzado', quantity: 1, unit: 'un' }]);
    const r2 = await ops(t, [{ op: 'item.update', id: itemByName('Esponja')?.id, sectionId: foreignSection }]);
    expect([r1.status, r2.status]).toEqual([404, 404]);
  });

  it('[QA-44] apelido com U+200B/U+FEFF/U+00AD: o simulado tira como o banco', async () => {
    const r = await mockShareCall({ action: 'open', code: SAMPLE_SHARE_CODE, nickname: 'Bi\u200b\ufeff\u00ada', accept18: true, acceptTerms: true });
    expect(r.status).toBe(200);
    expect(loadDb().shareSessions?.at(-1)?.nickname).toBe('Bia');
  });

  it('[QA-44] share.cancel de lista de outra conta: o banco responde ok (idempotente, nada muda); o simulado, not_found', () => {
    const db = loadDb();
    const other = '00000000-0000-4000-8000-0000000000b1';
    const ana = db.users.find((u) => u.id === ANA_ID);
    if (!ana) throw new Error('sem ana');
    db.users.push({ ...ana, id: other, username: 'outra' });
    saveDb(db);
    setMockSessionUserId(other);
    const r = mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never]);
    setMockSessionUserId(null);
    // app_private.share_close: UPDATE com RLS da conta => 0 linhas, sem erro (0017, "Idempotente").
    expect(r).toMatchObject({ ok: true });
    expect(loadDb().shareLinks?.find((l) => l.listId === SAMPLE_LIST_ID)?.status).toBe('active');
  });
});

// ===========================================================================
describe('ADV-S9 · atualização a cada 10 s', () => {
  it('dono: para ao sair da tela, com a aba escondida e quando o link deixa de valer; não vaza intervalo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const lists = new FakeListsBackend(ownerSnapshot());
    const now = new Date().toISOString();
    lists.share = { id: id(9), status: 'active', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), createdAt: now, cancelledAt: null, expiredAt: null, sessions: 0, devices: [] };
    const fetchAll = vi.spyOn(lists, 'fetchAll');
    const status = vi.spyOn(lists, 'shareStatus');
    const { unmount } = renderApp(listPath(L), { profile: ANA, lists });
    await screen.findByRole('heading', { name: 'Mercado', level: 1 });
    await waitFor(() => expect(screen.getByTestId('share-status')).toHaveTextContent('Link ativo'));
    const tick = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    let f = fetchAll.mock.calls.length;
    await tick(30_000);
    expect(fetchAll.mock.calls.length - f).toBeGreaterThanOrEqual(3);
    // Aba escondida: nada.
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    f = fetchAll.mock.calls.length;
    let s = status.mock.calls.length;
    await tick(30_000);
    expect([fetchAll.mock.calls.length - f, status.mock.calls.length - s]).toEqual([0, 0]);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    // O link é cancelado em outro aparelho: o próximo tick vê e a busca para.
    lists.share = { ...lists.share, status: 'cancelled', cancelledAt: now, sessions: 0, devices: [] };
    await tick(10_000);
    await waitFor(() => expect(screen.getByTestId('share-status')).toHaveTextContent('cancelado'));
    f = fetchAll.mock.calls.length;
    s = status.mock.calls.length;
    await tick(60_000);
    expect([fetchAll.mock.calls.length - f, status.mock.calls.length - s]).toEqual([0, 0]);
    // De novo ativo e então sai da tela: nenhum intervalo fica.
    lists.share = { ...lists.share, status: 'active', cancelledAt: null };
    unmount();
    f = fetchAll.mock.calls.length;
    s = status.mock.calls.length;
    await tick(60_000);
    expect([fetchAll.mock.calls.length - f, status.mock.calls.length - s]).toEqual([0, 0]);
  });

  it('comprador: lê a cada 10 s; para ao sair da lista e ao desmontar a tela', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = openLink();
    await accept();
    const tick = async (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    let n = reads();
    await tick(30_500);
    expect(reads() - n).toBeGreaterThanOrEqual(3);
    expect(reads() - n).toBeLessThanOrEqual(4);
    unmount();
    n = reads();
    await tick(60_000);
    expect(reads()).toBe(n);
    // Sair desta lista
    sent.length = 0;
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Sair desta lista' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, sair desta lista' }));
    await screen.findByText('Você saiu desta lista');
    n = reads();
    await tick(60_000);
    expect(reads()).toBe(n);
  });
});

// ===========================================================================
describe('ADV-S10 · texto do aviso = Avisos §5', () => {
  it('cada frase do aviso-comprador-link nos Avisos aparece igual na tela (lido do markdown, não copiado no teste)', async () => {
    const md = readFileSync(join(__dirname, '..', '..', 'docs', 'legal', 'avisos.md'), 'utf8');
    const section = md.split('`aviso-comprador-link`')[1]?.split('\n---')[0] ?? '';
    const lines = section
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('['))
      .map((l) => l.replace(/^- /, '').replace(/\*\*/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'));
    expect(lines.length).toBe(7);
    openLink();
    const form = await screen.findByRole('form', { name: 'Você recebeu uma lista de compras' });
    const text = (form.textContent ?? '').replace(/\s+/g, ' ');
    for (const l of lines) expect(text).toContain(l);
    expect(within(form).getByRole('button', { name: 'Continuar' })).toBeInTheDocument();
  });
});

// ===========================================================================
// Re-verificação v0.8.4 (card "P4 · QA: re-verificação final"): regressões das correções
// QA-42 (caminho normalizado) e QA-43 (fila antiga enviada ao abrir um link novo).
describe('ADV-S11 · re-verificação v0.8.4 (QA-42/43)', () => {
  /** Link A com 1 alteração na fila (sem internet); `prepare` mexe no link A; cola o link B. */
  async function queuedThenNewLink(prepare?: () => void) {
    openLink();
    await accept('Bia');
    const oldToken = sessionToken();
    setOnline(false);
    await userEvent.click(screen.getByRole('checkbox', { name: /Ovos/ }));
    await waitFor(() => expect(localStorage.getItem(SHOPPER_KEYS.queue)).toContain('item.update'));
    prepare?.();
    const fresh = anaNewLink();
    window.history.replaceState(null, '', `/compartilhada#c=${fresh.code}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    setOnline(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    sent.length = 0;
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    return { oldToken, fresh };
  }
  const withToken = (token: string) => sent.filter((s) => s.body.sessionToken === token).map((s) => s.body.action);
  const ownerOf = (key: string) => (JSON.parse(localStorage.getItem(key) ?? 'null') as { owner?: string } | null)?.owner;

  it('sessão antiga MORTA no servidor (link cancelado): tenta 1 vez, avisa "1 descartada", não aplica, para de usar o token velho e a sessão nova funciona', async () => {
    const { oldToken, fresh } = await queuedThenNewLink(() => {
      setMockSessionUserId(ANA_ID);
      mockApplyListOps([{ op: 'share.cancel', listId: SAMPLE_LIST_ID } as never]);
      setMockSessionUserId(null);
    });
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 });
    const alert = screen.getByText(/^Do link anterior:/);
    expect(alert.textContent).toBe('Do link anterior: A alteração que ainda não tinha sido enviada foi descartada.');
    expect(itemByName('Ovos')?.checked).toBe(false);
    expect(withToken(oldToken)).toEqual(['ops', 'leave']);
    const after = sent.length;
    await new Promise((r) => setTimeout(r, 1500));
    expect(sent.slice(after).filter((s) => s.body.sessionToken === oldToken)).toEqual([]);
    // As chaves do comprador agora são da sessão nova (o store velho não escreve nada depois).
    const session = JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as { token: string; localId: string };
    expect(session.token).not.toBe(oldToken);
    for (const key of [SHOPPER_KEYS.cache, SHOPPER_KEYS.queue]) expect([undefined, `shopper:${session.localId}`]).toContain(ownerOf(key));
    expect(localStorage.getItem(SHOPPER_KEYS.queue) ?? '').not.toContain('item.update');
    fireEvent.change(screen.getByRole('combobox', { name: 'Adicionar item' }), { target: { value: 'Leite' } });
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(loadDb().lists[ANA_ID]?.items.find((i) => i.listId === fresh.listId && i.name === 'Leite')).toBeTruthy(), { timeout: 4000 });
  });

  it('sessão antiga VIVA: a alteração vai para a lista antiga (com o apelido), sem aviso, e a vaga antiga é liberada', async () => {
    const { oldToken } = await queuedThenNewLink();
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 });
    expect(itemByName('Ovos')).toMatchObject({ checked: true, shopperNickname: 'Bia' });
    expect(screen.queryByText(/^Do link anterior:/)).not.toBeInTheDocument();
    // depois do envio ok, o store velho relê a lista (gravação que o clearShopperStorage apaga em seguida)
    expect(withToken(oldToken)).toEqual(['ops', 'read', 'leave']);
    expect(localStorage.getItem(SHOPPER_KEYS.cache) ?? '').not.toContain('Compra do mês');
    const link = loadDb().shareLinks?.find((l) => l.listId === SAMPLE_LIST_ID);
    expect(loadDb().shareSessions?.filter((s) => s.linkId === link?.id).map((s) => s.nickname)).toEqual(['Maria']);
  });

  it('sessão antiga VENCIDA no aparelho: nada é enviado com o token velho e o aviso conta a alteração', async () => {
    const { oldToken } = await queuedThenNewLink(() => {
      const s = JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as Record<string, unknown>;
      localStorage.setItem(SHARE_SESSION_KEY, JSON.stringify({ ...s, expiresAt: new Date(Date.now() - 1000).toISOString() }));
    });
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 });
    expect(withToken(oldToken)).toEqual([]);
    expect(screen.getByText(/^Do link anterior:/)).toHaveTextContent('A alteração que ainda não tinha sido enviada foi descartada.');
  });

  it('servidor lento (> 3 s) para a fila antiga: a tela segue em ~3 s; o store velho, parado, não escreve nas chaves da sessão nova quando a resposta chega', async () => {
    const t0 = Date.now();
    slow = { ops: 3500 };
    await queuedThenNewLink();
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 }, { timeout: 6000 });
    expect(Date.now() - t0).toBeLessThan(6000);
    expect(screen.getByText(/^Do link anterior:/)).toBeInTheDocument();
    // A op atrasada chega DEPOIS do leave da sessão antiga: aqui é recusada (share_expired). No
    // servidor de verdade a ordem não é garantida: por isso o aviso diz "pode não ter sido enviada"
    // e não "descartada" (QA-47).
    expect(screen.getByText(/^Do link anterior:/)).toHaveTextContent('A alteração que ainda estava sendo enviada pode não ter sido enviada.');
    expect(screen.getByText(/^Do link anterior:/)).not.toHaveTextContent('descartada');
    await new Promise((r) => setTimeout(r, 1500));
    expect(itemByName('Ovos')?.checked).toBe(false);
    const session = JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as { localId: string };
    for (const key of [SHOPPER_KEYS.cache, SHOPPER_KEYS.queue]) expect([undefined, `shopper:${session.localId}`]).toContain(ownerOf(key));
    expect(localStorage.getItem(SHOPPER_KEYS.cache) ?? '').not.toContain('Compra do mês');
  }, 20_000);

  it('[QA-46] link novo com a sessão antiga viva: o `leave` da sessão antiga não segura a tela (antes ia em segundo plano)', async () => {
    openLink();
    await accept('Bia');
    const fresh = anaNewLink();
    window.history.replaceState(null, '', `/compartilhada#c=${fresh.code}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    slow = { leave: 5000 };
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    // Com o leave lento (até 15 s no cliente), a lista nova deveria aparecer logo.
    await screen.findByRole('heading', { name: 'Outra lista', level: 1 }, { timeout: 2000 });
  }, 20_000);

  it('caminho normalizado: barra(s) no fim, ?busca e hashchange capturam; caminhos parecidos não', () => {
    const run = (pathname: string, search: string, hash: string) => {
      forgetShareCode();
      const replaced: string[] = [];
      captureShareCode({ pathname, search, hash }, { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void replaced.push(String(url)) });
      return { replaced, code: peekShareCode() };
    };
    expect(run('/compartilhada//', '?x=1&y=2', `#c=${SAMPLE_SHARE_CODE}`)).toEqual({ replaced: ['/compartilhada//?x=1&y=2'], code: SAMPLE_SHARE_CODE });
    expect(run('/compartilhada/', '', `#x=1&c=${SAMPLE_SHARE_CODE}`)).toEqual({ replaced: ['/compartilhada/'], code: SAMPLE_SHARE_CODE });
    expect(run('/compartilhada/', '?c=outro', `#c=curto`)).toEqual({ replaced: ['/compartilhada/?c=outro'], code: '' });
    for (const other of ['/compartilhadas', '/compartilhada-x/', '/lista/', '/', '/x/compartilhada']) {
      expect(run(other, '', `#c=${SAMPLE_SHARE_CODE}`), other).toEqual({ replaced: [], code: null });
    }
    // código só na busca (não é o formato do link): não é lido nem apagado
    expect(run('/compartilhada', `?c=${SAMPLE_SHARE_CODE}`, '')).toEqual({ replaced: [], code: null });
  });

  it('hashchange com a tela aberta em /compartilhada/?x=1: o código novo sai da barra e o aviso abre', async () => {
    window.history.replaceState(null, '', '/compartilhada/?x=1');
    renderApp('/compartilhada/?x=1');
    await screen.findByText('Para abrir uma lista compartilhada, use o link que você recebeu.');
    window.history.replaceState(null, '', `/compartilhada/?x=1#c=${SAMPLE_SHARE_CODE}`);
    await act(async () => {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' })).toBeInTheDocument();
    expect(window.location.href).not.toContain(SAMPLE_SHARE_CODE);
    expect(window.location.search).toBe('?x=1');
  });
});
