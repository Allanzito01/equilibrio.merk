// Testes ADVERSARIAIS da Parte 5 (lista por voz), v0.9.1. Relatório: docs/reviews/p5.md.
// Achado aberto = it.fails('[QA-xx] …'): passa enquanto o achado existir; corrigido, vira it.
//
// VOZ-1  promessa legal: sem áudio próprio, microfone só depois do aviso e do toque, para sozinho
// VOZ-2  a transcrição não vai para o aparelho, o console nem a rede antes de "Adicionar"
// VOZ-3  injeção pelo texto reconhecido: controles, bidi, HTML, nome enorme, centenas de itens
// VOZ-4  parser: frases reais em pt-BR com quantidade/unidade erradas de forma perigosa
// VOZ-5  duplicados e Desfazer (inclusive offline e depois da releitura)
// VOZ-6  quem recebeu o link (Parte 4): só item.create/update/delete, com a marca
// VOZ-7  acessibilidade: aria-live, foco, erros por campo
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPath } from './lib/access';
import type { ListsSnapshot } from './lib/api-types';
import { emptySnapshot } from './lib/lists/ops';
import { mockApplyListOps } from './lib/api-mock';
import { ANA_ID, loadDb, resetMockDb, SAMPLE_LIST_ID, SAMPLE_SHARE_CODE, setMockSessionUserId } from './lib/mock-store';
import { captureShareCode, forgetShareCode, SHARE_SESSION_KEY, SHOPPER_KEYS } from './lib/share/session';
import { parseSpeech, planVoiceOps, resolveVoiceUndo, VOICE_MAX_ITEMS } from './lib/voice/parse';
import { FakeRecognition, installFakeSpeech, uninstallFakeSpeech } from './test/fake-speech';
import { ANA, FakeListsBackend, renderApp } from './test/render';

const shareBodies: Record<string, unknown>[] = [];
vi.mock('./lib/share/client', async () => {
  const { mockShareCall } = await import('./lib/api-mock');
  return {
    callShare: async (body: Record<string, unknown>) => {
      shareBodies.push(JSON.parse(JSON.stringify(body)) as Record<string, unknown>);
      if (navigator.onLine === false) return { kind: 'network' };
      const r = await mockShareCall(body);
      if (r.body.ok) return { kind: 'ok', data: r.body.data };
      return { kind: 'error', status: r.status, code: r.body.error.code, message: r.body.error.message, opIndex: r.body.error.opIndex ?? null };
    },
  };
});

const id = (n: number) => `95000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
function snapshot(): ListsSnapshot {
  const at = '2026-12-20T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    sections: [{ ...row, id: id(9), listId: L, name: 'Padaria', position: 0 }],
    items: [
      { ...row, id: id(2), listId: L, sectionId: null, name: 'Arroz', quantity: 1, unit: 'kg', priceCents: null, checked: false, position: 0 },
      { ...row, id: id(3), listId: L, sectionId: null, name: 'Café', quantity: 1, unit: 'pacote', priceCents: null, checked: true, position: 1 },
    ],
  };
}
function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}
const MOCK_DB_KEY = 'equilibrio-merk-mock-db';
const deviceDump = () =>
  JSON.stringify([Object.entries({ ...localStorage }).filter(([k]) => k !== MOCK_DB_KEY), Object.entries({ ...sessionStorage })]);

let consoleText = '';
let fetchCalls = 0;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetShareCode();
  resetMockDb();
  installFakeSpeech();
  shareBodies.length = 0;
  consoleText = '';
  fetchCalls = 0;
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      consoleText += `${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    });
  }
  vi.stubGlobal('fetch', async () => {
    fetchCalls += 1;
    throw new Error('rede não esperada nos testes de voz');
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  uninstallFakeSpeech();
  setOnline(true);
});

async function openOwner(snap: ListsSnapshot = snapshot()) {
  const lists = new FakeListsBackend(snap);
  const utils = renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
  return { ...utils, lists };
}
/** Toca no microfone (aceita o aviso), "fala" cada frase final e para. */
async function speak(...finals: string[]) {
  await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
  const use = screen.queryByRole('button', { name: 'Usar a voz' });
  if (use) await userEvent.click(use);
  await act(async () => {
    for (const f of finals) FakeRecognition.last().say(f);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
}
const reviewForm = () => screen.findByRole('form', { name: 'Confira os itens falados' });
/** 'Adicionar' do resumo da voz (o Adicionar item rápido tem o mesmo nome). */
const add = async () => userEvent.click(within(await reviewForm()).getByRole('button', { name: 'Adicionar' }));
const status = () => document.querySelector('.voice__status')?.textContent ?? '';
const live = (lists: FakeListsBackend) => lists.snapshot.items.filter((i) => !i.deletedAt);

// ===========================================================================
describe('VOZ-1 · promessa legal: áudio e microfone', () => {
  it('nenhum código do app usa getUserMedia, MediaRecorder, AudioContext ou envia áudio; Permissions-Policy só libera o microfone do próprio site', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f) && !/\.test\.tsx?$/.test(f) && !p.includes(`${join('src', 'test')}`)) files.push(p);
      }
    };
    walk(__dirname);
    // sem comentários (o speech.ts diz no comentário que NÃO usa getUserMedia/MediaRecorder)
    const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const offenders = files.filter((p) => /getUserMedia|MediaRecorder|AudioContext|createMediaStreamSource|mediaDevices/.test(code(p)));
    expect(offenders).toEqual([]);
    const headers = readFileSync(join(__dirname, '..', 'public', '_headers'), 'utf8');
    expect(headers).toMatch(/Permissions-Policy: microphone=\(self\)/);
  });

  it('abrir a tela, tocar no microfone e "Agora não" nunca criam o reconhecimento; só "Usar a voz" cria e liga, em pt-BR', async () => {
    await openOwner();
    expect(FakeRecognition.instances).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    expect(screen.getByRole('heading', { name: 'Antes de usar a voz' })).toBeInTheDocument();
    expect(FakeRecognition.instances).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Agora não' }));
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(Object.keys({ ...localStorage }).filter((k) => k.startsWith('equilibrio-merk-voz:'))).toEqual([]);
    // tocar de novo mostra o aviso de novo (a recusa não fica guardada como aceite)
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    expect(FakeRecognition.instances).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.last()).toMatchObject({ started: true, lang: 'pt-BR', continuous: true, interimResults: true });
  });

  it('sair da tela enquanto ouve desliga o microfone e não deixa temporizador', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { unmount } = await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    const rec = FakeRecognition.last();
    expect(rec.started).toBe(true);
    unmount();
    expect(rec.started).toBe(false);
    expect(rec.onresult).toBeNull(); // handlers soltos: nada chega à tela desmontada
    await act(async () => {
      await vi.advanceTimersByTimeAsync(70_000);
    });
    expect(rec.stopped).toBe(0); // o temporizador de 60 s não dispara depois de sair
  });

  it('o aviso na tela é o aviso-microfone dos Avisos §4 (lido do markdown)', async () => {
    const md = readFileSync(join(__dirname, '..', '..', 'docs', 'legal', 'avisos.md'), 'utf8');
    const section = md.split('`aviso-microfone`')[1]?.split('\n---')[0] ?? '';
    const lines = section
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('['))
      .map((l) => l.replace(/\*\*/g, ''));
    expect(lines).toHaveLength(3);
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    const box = screen.getByRole('heading', { name: 'Antes de usar a voz' }).closest('section');
    const text = (box?.textContent ?? '').replace(/\s+/g, ' ');
    for (const l of lines) expect(text).toContain(l);
    expect(within(box as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(['Usar a voz', 'Agora não']);
  });
});

// ===========================================================================
describe('VOZ-2 · a transcrição só existe na tela até "Adicionar"', () => {
  it('provisório, finais, resumo e cancelar: nada no aparelho, no console nem na rede; depois de "Adicionar", só os nomes limpos na fila', async () => {
    const { lists } = await openOwner();
    const SECRET = 'palavra secreta';
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      FakeRecognition.last().say(`eu quero ${SECRET} provisória`, false);
    });
    expect(screen.getByTestId('voice-interim')).toHaveTextContent(SECRET);
    await act(async () => {
      FakeRecognition.last().say(`eu quero dois quilos de ${SECRET} por favor`);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
    await reviewForm();
    expect(deviceDump()).not.toMatch(/secreta|quero|favor/i);
    expect(consoleText).not.toMatch(/secreta/i);
    expect(lists.sent).toEqual([]);
    expect(fetchCalls).toBe(0);
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(document.body.textContent).not.toMatch(/secreta/i);
    expect(deviceDump()).not.toMatch(/secreta/i);
    // agora adiciona: a fila leva o nome do item, não a frase falada
    await speak(`eu quero dois quilos de ${SECRET} por favor`);
    await reviewForm();
    await add();
    await waitFor(() => expect(lists.sent.flat().length).toBeGreaterThan(0), { timeout: 3000 });
    expect(JSON.stringify(lists.sent)).toContain('Palavra secreta');
    expect(JSON.stringify(lists.sent)).not.toMatch(/quero|favor/);
    expect(deviceDump()).not.toMatch(/quero|favor/);
    expect(fetchCalls).toBe(0);
  });
});

// ===========================================================================
describe('VOZ-3 · injeção pelo texto reconhecido', () => {
  it('HTML e controles viram texto literal; nome enorme é cortado em 80; nada executa', async () => {
    const { lists } = await openOwner();
    const huge = 'x'.repeat(5000);
    await speak('<img src=x onerror="alert(1)"> dois quilos', `um pacote de ar\u0000r\u0007oz e ${huge}`);
    const form = await reviewForm();
    const names = within(form).getAllByRole('textbox', { name: /^Item \d+$/ }).map((i) => (i as HTMLInputElement).value);
    expect(names[0]).toBe('<img src=x onerror="alert(1)">');
    expect(names[1]).toBe('Ar r oz');
    expect(names[2]).toHaveLength(80);
    expect(document.querySelector('img[src="x"]')).toBeNull();
    await add();
    await waitFor(() => expect(live(lists).length).toBe(5), { timeout: 3000 });
    expect((window as { __voz?: number }).__voz).toBeUndefined();
    expect(document.querySelector('img[src="x"]')).toBeNull();
    // eslint-disable-next-line no-control-regex
    expect(live(lists).every((i) => i.name.length <= 80 && !/[\u0000-\u001f]/.test(i.name))).toBe(true);
  });

  it('300 itens numa fala: o resumo mostra 50 e avisa; frases vazias ou só ruído não abrem resumo', async () => {
    const text = Array.from({ length: 300 }, (_, i) => `item numero ${i + 1}`).join(', ');
    const t0 = performance.now();
    expect(parseSpeech(text)).toHaveLength(300);
    expect(parseSpeech(`${'muito '.repeat(20_000)}arroz`)).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(1000);
    await openOwner();
    await speak(text);
    const form = await reviewForm();
    expect(within(form).getAllByRole('textbox', { name: /^Item \d+$/ })).toHaveLength(VOICE_MAX_ITEMS);
    expect(status()).toContain(`Só os ${VOICE_MAX_ITEMS} primeiros entram de uma vez.`);
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    for (const noise of ['hmm ahn né', ' , , e e mais ', 'ah então tá']) {
      await speak(noise);
      expect(screen.queryByRole('form', { name: 'Confira os itens falados' })).not.toBeInTheDocument();
      expect(status()).toBe('Não entendi nenhum item. Tente de novo ou digite.');
    }
  });

  it('[QA-52] palavras de fechamento ditas no fim da lista ("pronto", "é isso", "só isso", "mais nada", "tchau", "por favor, obrigado") não viram item', () => {
    for (const tail of ['pronto', 'é isso', 'só isso', 'mais nada', 'tchau', 'por favor obrigado', 'é isso aí obrigado']) {
      expect(parseSpeech(`dois quilos de arroz, ${tail}`), tail).toEqual([{ name: 'Arroz', quantity: 2, unit: 'kg' }]);
    }
  });

  it('números absurdos ficam no teto da Parte 2 (9999) e nunca viram NaN/Infinity', () => {
    for (const phrase of ['99999999 quilos de arroz', '1e308 quilos de arroz', 'mil quilos de arroz', 'novecentos e noventa e nove pacotes de café']) {
      for (const item of parseSpeech(phrase)) {
        expect(Number.isFinite(item.quantity), phrase).toBe(true);
        expect(item.quantity, phrase).toBeGreaterThan(0);
        expect(item.quantity, phrase).toBeLessThanOrEqual(9999);
      }
    }
  });

  it('nome com marca de direção: na lista vai isolado (<bdi>); no resumo "Entendi:" vai cru (só quem falou vê; o banco tira na 0018)', async () => {
    const { lists } = await openOwner();
    await speak('dois quilos de abc\u202edef');
    await reviewForm();
    expect(status()).toContain('Abc\u202edef'); // INFO (QA-53): sem FSI/PDI no texto do status
    await add();
    await waitFor(() => expect(live(lists).some((i) => i.name.includes('\u202e'))).toBe(true), { timeout: 3000 });
    const name = [...document.querySelectorAll('.item__name bdi')].find((b) => b.textContent?.includes('\u202e'));
    expect(name).toBeTruthy();
  });
});

// ===========================================================================
describe('VOZ-4 · parser: frases reais com quantidade perigosa', () => {
  const one = (phrase: string) => parseSpeech(phrase)[0];

  it('frases comuns saem certas (sem unidade decimal indevida)', () => {
    const cases: [string, string, number, string][] = [
      ['meio quilo de presunto', 'Presunto', 0.5, 'kg'],
      ['dois quilos e meio de arroz', 'Arroz', 2.5, 'kg'],
      ['um litro e meio de leite', 'Leite', 1.5, 'L'],
      ['duzentos e cinquenta gramas de manteiga', 'Manteiga', 250, 'g'],
      ['meia dúzia de ovos', 'Ovos', 6, 'un'],
      ['uma dúzia e meia de ovos', 'Ovos', 18, 'un'],
      ['um pacote e meio de café', 'Café', 2, 'pacote'],
      ['meio pacote de café', 'Café', 1, 'pacote'],
      ['2,5 kg de batata', 'Batata', 2.5, 'kg'],
      ['leite ninho 400 gramas', 'Leite ninho', 400, 'g'],
      ['250g de manteiga', 'Manteiga', 250, 'g'],
      ['trinta ovos', 'Ovos', 30, 'un'],
    ];
    for (const [phrase, name, quantity, unit] of cases) expect(one(phrase), phrase).toEqual({ name, quantity, unit });
  });

  it('[QA-48] "1.500 gramas" / "2.000 ml" (milhar com ponto, como o reconhecedor escreve em pt-BR) não viram 1,5 g / 2 ml', () => {
    expect(one('1.500 gramas de carne')).toEqual({ name: 'Carne', quantity: 1500, unit: 'g' });
    expect(one('2.000 ml de leite')).toEqual({ name: 'Leite', quantity: 2000, unit: 'ml' });
  });

  it('[QA-48] "mil e quinhentos gramas" não perde o mil (hoje: 500 g)', () => {
    expect(parseSpeech('mil e quinhentos gramas de carne')).toEqual([{ name: 'Carne', quantity: 1500, unit: 'g' }]);
  });

  it('[QA-48] "um quilo e 500 gramas de carne" não vira só 500 g (o quilo some sem aviso)', () => {
    const items = parseSpeech('um quilo e 500 gramas de carne');
    const grams = items.reduce((s, i) => s + (i.unit === 'kg' ? i.quantity * 1000 : i.unit === 'g' ? i.quantity : 0), 0);
    expect(grams).toBe(1500);
  });

  it('[QA-48] "dúzia e meia de ovos" (sem "uma") são 18, não 1', () => {
    expect(one('dúzia e meia de ovos')).toEqual({ name: 'Ovos', quantity: 18, unit: 'un' });
  });
});

// ===========================================================================
describe('VOZ-5 · duplicados e Desfazer', () => {
  it('soma pela chave e unidade só em item não marcado; unidade diferente ou marcado cria outro; Desfazer volta exatamente (com o envio e a releitura no meio)', async () => {
    const { lists } = await openOwner();
    const before = structuredClone(lists.snapshot.items);
    await speak('dois quilos de ARROZ, um pacote de café, arroz 500 gramas');
    await reviewForm();
    await add();
    await waitFor(() => expect(lists.sent.length).toBeGreaterThan(0), { timeout: 3000 });
    const ops = lists.sent.flat();
    expect(ops.find((o) => o.op === 'item.update')).toEqual({ op: 'item.update', id: id(2), quantity: 3 });
    expect(ops.filter((o) => o.op === 'item.create').map((o) => (o as { name: string; unit: string }).name + '/' + (o as { unit: string }).unit)).toEqual(['Café/pacote', 'Arroz/g']);
    expect(screen.getByText(/3 itens adicionados \(1 somado/)).toBeInTheDocument();
    // a releitura depois do envio já aconteceu (o store relê ao enviar); agora desfaz
    const sentBefore = lists.sent.length;
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(lists.sent.length).toBeGreaterThan(sentBefore), { timeout: 3000 });
    const after = lists.snapshot.items;
    expect(after.find((i) => i.id === id(2))?.quantity).toBe(1);
    expect(after.filter((i) => !i.deletedAt).map((i) => i.id).sort()).toEqual(before.map((i) => i.id).sort());
    expect(after.filter((i) => i.deletedAt).length).toBe(2); // os criados foram para a lixeira (D6)
  });

  it('sem internet: adicionar + Desfazer ficam na fila e chegam juntos; o servidor termina igual ao começo', async () => {
    const { lists } = await openOwner();
    lists.offline = true;
    setOnline(false);
    await speak('dois quilos de arroz e três sabonetes');
    await reviewForm();
    await add();
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(screen.getByText('Desfeito: os itens falados saíram da lista.')).toBeInTheDocument();
    lists.offline = false;
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    // Grupos automáticos: sabonete cria a sublista "Higiene e Beleza"; o Desfazer a leva junto.
    await waitFor(() => expect(lists.sent.flat().length).toBe(6), { timeout: 4000 });
    expect(lists.snapshot.items.find((i) => i.id === id(2))?.quantity).toBe(1);
    expect(live(lists).map((i) => i.name).sort()).toEqual(['Arroz', 'Café']);
    expect(lists.snapshot.sections.filter((x) => !x.deletedAt).map((x) => x.name)).toEqual(['Padaria']);
  });

  it('[QA-49] Desfazer depois de outra alteração no item somado: desfaz só a soma da voz (não apaga a alteração feita depois)', async () => {
    const { lists } = await openOwner();
    await speak('dois quilos de arroz');
    await reviewForm();
    await add();
    // Arroz 1 → 3 kg pela voz; em seguida a pessoa (ou o outro aparelho, na releitura) muda para 5
    await userEvent.click(screen.getByRole('button', { name: 'Editar Arroz' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Arroz' }));
    const qty = editor.getByLabelText('Quantidade');
    await userEvent.clear(qty);
    await userEvent.type(qty, '5');
    await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    // Corrigido (decisão do líder): o Desfazer subtrai da quantidade ATUAL o que a voz somou (5 − 2 = 3).
    // Espera o envio chegar ao servidor (antes, o `not.toBe(5)` passava com o 1 de antes do envio).
    await waitFor(() => expect(lists.snapshot.items.find((i) => i.id === id(2))?.quantity).toBe(3), { timeout: 5000 });
    expect(status()).toBe('Desfeito: os itens falados saíram da lista.');
  });

  it('planVoiceOps: soma acima de 9999 cria outro item em vez de estourar; Desfazer de soma em decimal é exato', () => {
    const at = '2026-12-20T10:00:00.000Z';
    const base = { deletedAt: null, createdAt: at, updatedAt: at, listId: L, sectionId: null, priceCents: null, checked: false, position: 0 };
    const existing = [
      { ...base, id: id(20), name: 'Arroz', quantity: 9998, unit: 'kg' as const },
      { ...base, id: id(21), name: 'Queijo', quantity: 0.1, unit: 'kg' as const },
    ];
    let n = 100;
    const plan = planVoiceOps(
      [
        { name: 'Arroz', quantity: 2, unit: 'kg' },
        { name: 'Queijo', quantity: 0.2, unit: 'kg' },
      ],
      existing,
      L,
      null,
      () => id((n += 1)),
    );
    expect(plan.ops).toEqual([
      { op: 'item.create', id: id(101), listId: L, sectionId: null, name: 'Arroz', quantity: 2, unit: 'kg' },
      { op: 'item.update', id: id(21), quantity: 0.3 },
    ]);
    expect(plan.undo).toEqual([{ op: 'item.delete', id: id(101) }, { op: 'item.update', id: id(21), quantity: 0.1 }]);
  });
});

// ===========================================================================
describe('VOZ-6 · quem recebeu o link (Parte 4)', () => {
  it('pela voz só saem item.create/item.update/item.delete, com a marca do apelido; a sublista escolhida vale; aviso guardado por sessão (e fica depois de sair)', async () => {
    window.history.replaceState(null, '', `/compartilhada#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    fireEvent.change(screen.getByLabelText('Apelido (opcional)'), { target: { value: 'Bia' } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
    await userEvent.selectOptions(screen.getByLabelText('Em qual sublista'), 'Padaria');
    await speak('dois quilos de arroz 5 kg, uma dúzia de ovos e um bolo');
    await reviewForm();
    await add();
    await waitFor(() => expect(loadDb().lists[ANA_ID]?.items.some((i) => i.name === 'Bolo')).toBe(true), { timeout: 4000 });
    const items = loadDb().lists[ANA_ID]?.items ?? [];
    const bolo = items.find((i) => i.name === 'Bolo');
    const padaria = loadDb().lists[ANA_ID]?.sections.find((s) => s.name === 'Padaria');
    expect(bolo).toMatchObject({ shopperMarked: true, shopperNickname: 'Bia', sectionId: padaria?.id, listId: SAMPLE_LIST_ID });
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(loadDb().lists[ANA_ID]?.items.find((i) => i.name === 'Bolo')?.deletedAt).toBeTruthy(), { timeout: 4000 });
    const kinds = new Set(shareBodies.filter((b) => b.action === 'ops').flatMap((b) => (b.ops as { op: string }[]).map((o) => o.op)));
    expect([...kinds].every((k) => ['item.create', 'item.update', 'item.delete'].includes(k))).toBe(true);
    const session = JSON.parse(localStorage.getItem(SHARE_SESSION_KEY) ?? '{}') as { localId: string };
    expect(localStorage.getItem(`equilibrio-merk-voz:shopper:${session.localId}`)).toBe('1');
    await userEvent.click(screen.getByRole('button', { name: 'Sair desta lista' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, sair desta lista' }));
    await screen.findByText('Você saiu desta lista');
    // INFO (QA-53): a escolha da voz da sessão que saiu continua no aparelho (só "1", sem texto)
    expect(localStorage.getItem(`equilibrio-merk-voz:shopper:${session.localId}`)).toBe('1');
  });

  it('o link morre enquanto ouve: o microfone desliga', async () => {
    window.history.replaceState(null, '', `/compartilhada#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    const rec = FakeRecognition.last();
    expect(rec.started).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Sair desta lista' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sim, sair desta lista' }));
    await screen.findByText('Você saiu desta lista');
    expect(rec.started).toBe(false);
  });
});

// ===========================================================================
describe('VOZ-7 · acessibilidade', () => {
  it('"Ouvindo…" e o resumo saem no aria-live; o foco vai ao título do aviso e do resumo; tudo por teclado', async () => {
    await openOwner();
    const mic = screen.getByRole('button', { name: 'Falar os itens' });
    mic.focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement?.textContent).toBe('Antes de usar a voz');
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe('Usar a voz');
    await userEvent.keyboard('{Enter}');
    const region = document.querySelector('.voice__status');
    expect(region?.getAttribute('aria-live')).toBe('polite');
    expect(region).toHaveTextContent('Ouvindo…');
    await act(async () => {
      FakeRecognition.last().say('dois quilos de arroz');
    });
    screen.getByRole('button', { name: 'Parar de ouvir' }).focus();
    await userEvent.keyboard('{Enter}');
    await reviewForm();
    expect(document.activeElement?.textContent).toBe('Confira os itens falados');
    expect(region).toHaveTextContent('Entendi: Arroz 2 kg.');
  });

  for (const [label, act2] of [
    ['"Agora não"', 'decline'],
    ['"Adicionar"', 'confirm'],
    ['"Cancelar"', 'cancel'],
  ] as const) {
    it(`[QA-50] depois de ${label}, o foco volta a um lugar útil (microfone ou campo do item), não ao <body>`, async () => {
      await openOwner();
      if (act2 === 'decline') {
        await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
        await userEvent.click(screen.getByRole('button', { name: 'Agora não' }));
      } else {
        await speak('dois quilos de arroz');
        await reviewForm();
        if (act2 === 'confirm') await add();
        else await userEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
      }
      expect(document.activeElement).not.toBe(document.body);
    });
  }

  it('[QA-51] erro de quantidade no resumo: o campo de quantidade fica inválido e descrito pelo erro (não o do nome)', async () => {
    await openOwner();
    await speak('dois quilos de arroz');
    const form = await reviewForm();
    const qty = within(form).getByRole('textbox', { name: 'Quantidade' });
    await userEvent.clear(qty);
    await userEvent.type(qty, 'abc');
    await add();
    const name = within(form).getByRole('textbox', { name: 'Item 1' });
    expect(qty).toHaveAttribute('aria-invalid', 'true');
    expect(qty).toHaveAccessibleDescription(/Digite um número/);
    expect(name).not.toHaveAttribute('aria-invalid');
  });

  it('nome com mais de 80 no resumo: nada é adicionado e a linha fica marcada com o limite (QA-51)', async () => {
    const { lists } = await openOwner();
    await speak('dois quilos de arroz');
    const form = await reviewForm();
    const name = within(form).getByRole('textbox', { name: 'Item 1' });
    fireEvent.change(name, { target: { value: 'a'.repeat(120) } });
    await add();
    expect(screen.getByRole('form', { name: 'Confira os itens falados' })).toBeInTheDocument();
    expect(name).toHaveAttribute('maxLength', '80');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription(/80/);
    expect(live(lists).length).toBe(2);
  });
});

afterEach(() => cleanup());

// ===========================================================================
// Re-verificação v0.9.2 (card "P5 · QA: re-verificação final"): regressões das correções QA-48..52.
describe('VOZ-8 · re-verificação v0.9.2', () => {
  it('"mil" com outras palavras e milhar × decimal', () => {
    const cases: [string, string, number, string][] = [
      ['mil e uma velas', 'Velas', 1001, 'un'],
      ['dois mil e quinhentos ml de leite', 'Leite', 2500, 'ml'],
      ['mil e quinhentos gramas de carne', 'Carne', 1500, 'g'],
      ['um mil gramas de açúcar', 'Açúcar', 1000, 'g'],
      ['mil duzentos gramas de farinha', 'Farinha', 1200, 'g'],
      ['2 mil gramas de farinha', 'Farinha', 2000, 'g'],
      ['1.5 kg de feijão', 'Feijão', 1.5, 'kg'],
      ['0.500 kg de queijo', 'Queijo', 0.5, 'kg'],
      ['2.50 kg de batata', 'Batata', 2.5, 'kg'],
      ['1.234,5 g de queijo', 'Queijo', 1234.5, 'g'],
      ['1,500 kg de carne', 'Carne', 1.5, 'kg'],
      ['12.5 l de água', 'Água', 12.5, 'L'],
      ['.5 kg de feijão', 'Feijão', 0.5, 'kg'],
      ['um quilo e meio de tomate', 'Tomate', 1.5, 'kg'],
      ['vinte e cinco ovos', 'Ovos', 25, 'un'],
      ['duas dúzias e meia de ovos', 'Ovos', 30, 'un'],
    ];
    for (const [phrase, name, quantity, unit] of cases) expect(parseSpeech(phrase), phrase).toEqual([{ name, quantity, unit }]);
    // pedaço só com quantidade e sem par compatível: linha sem nome (nunca some calado)
    expect(parseSpeech('dois mil e quinhentos ml')).toEqual([{ name: '', quantity: 2500, unit: 'ml' }]);
    expect(parseSpeech('dois quilos e um pacote de café')).toEqual([
      { name: '', quantity: 2, unit: 'kg' },
      { name: 'Café', quantity: 1, unit: 'pacote' },
    ]);
  });

  it('[QA-54] "arroz, dois quilos, feijão um quilo" (quantidade dita depois do nome, com pausa): os 2 kg não vão para o feijão', () => {
    // hoje: Arroz 1 un + Feijão 3 kg (a quantidade sem nome soma no item SEGUINTE, calada)
    const got = parseSpeech('arroz, dois quilos, feijão um quilo');
    expect(got.find((i) => i.name === 'Feijão')).toEqual({ name: 'Feijão', quantity: 1, unit: 'kg' });
  });

  it('[QA-54] "carne, 500 gramas e frango 1 kg": o frango não vira 1500 g', () => {
    const got = parseSpeech('carne, 500 gramas e frango 1 kg');
    expect(got.find((i) => i.name === 'Frango')).toEqual({ name: 'Frango', quantity: 1, unit: 'kg' });
  });

  it('[QA-55] número por extenso dentro do nome continua por extenso ("Café três corações", "Pão sete grãos"), como na v0.9.1', () => {
    expect(parseSpeech('um pacote de café três corações')).toEqual([{ name: 'Café três corações', quantity: 1, unit: 'pacote' }]);
    expect(parseSpeech('pão sete grãos')).toEqual([{ name: 'Pão sete grãos', quantity: 1, unit: 'un' }]);
  });

  it('[QA-56] "pronto" no fim do nome de produto ("feijão pronto", "molho pronto") não é cortado como fechamento', () => {
    expect(parseSpeech('feijão pronto')).toEqual([{ name: 'Feijão pronto', quantity: 1, unit: 'un' }]);
    expect(parseSpeech('molho pronto')).toEqual([{ name: 'Molho pronto', quantity: 1, unit: 'un' }]);
  });

  it('pedaço sem nome na tela: a linha vem com o erro ligado ao campo do nome, e "Adicionar" só passa com o nome', async () => {
    const { lists } = await openOwner();
    await speak('dois quilos e um pacote de café');
    const form = await reviewForm();
    const name1 = within(form).getByRole('textbox', { name: 'Item 1' });
    expect(name1).toHaveValue('');
    expect(name1).toHaveAttribute('aria-invalid', 'true');
    expect(name1).toHaveAccessibleDescription('Diga ou digite o nome do item.');
    expect(status()).toContain('(sem nome) 2 kg');
    await add();
    expect(screen.getByRole('form', { name: 'Confira os itens falados' })).toBeInTheDocument();
    expect(lists.sent).toEqual([]);
    await userEvent.type(name1, 'Feijão');
    expect(name1).not.toHaveAttribute('aria-invalid');
    await add();
    await waitFor(() => expect(live(lists).map((i) => i.name)).toEqual(expect.arrayContaining(['Feijão', 'Café'])), { timeout: 3000 });
  });

  it('resolveVoiceUndo: subtrai do atual; item na lixeira, unidade trocada ou abaixo do mínimo → não mexe e avisa', () => {
    const at = '2026-12-20T10:00:00.000Z';
    const base = { createdAt: at, updatedAt: at, listId: L, sectionId: null, priceCents: null, checked: false, position: 0 };
    const plan = {
      createdIds: [id(50)],
      added: [
        { id: id(20), name: 'Arroz', unit: 'kg' as const, amount: 2 },
        { id: id(21), name: 'Queijo', unit: 'kg' as const, amount: 0.2 },
        { id: id(22), name: 'Sabão', unit: 'un' as const, amount: 3 },
        { id: id(23), name: 'Leite', unit: 'L' as const, amount: 1 },
        { id: id(24), name: 'Ovos', unit: 'un' as const, amount: 6 },
      ],
    };
    const current = [
      { ...base, deletedAt: null, id: id(20), name: 'Arroz', quantity: 5, unit: 'kg' as const }, // outro aparelho pôs 5
      { ...base, deletedAt: null, id: id(21), name: 'Queijo', quantity: 0.3, unit: 'kg' as const },
      { ...base, deletedAt: null, id: id(22), name: 'Sabão', quantity: 2, unit: 'un' as const }, // reduziram para 2 (< 3)
      { ...base, deletedAt: null, id: id(23), name: 'Leite', quantity: 2, unit: 'ml' as const }, // trocaram a unidade
      { ...base, deletedAt: at, id: id(24), name: 'Ovos', quantity: 12, unit: 'un' as const }, // foi para a lixeira
    ];
    expect(resolveVoiceUndo(plan, current)).toEqual({
      ops: [
        { op: 'item.delete', id: id(50) },
        { op: 'item.update', id: id(20), quantity: 3 },
        { op: 'item.update', id: id(21), quantity: 0.1 },
      ],
      changed: ['Sabão', 'Leite', 'Ovos'],
    });
  });

  async function openShopper() {
    window.history.replaceState(null, '', `/compartilhada#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    fireEvent.change(screen.getByLabelText('Apelido (opcional)'), { target: { value: 'Bia' } });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
  }
  const sponge = () => loadDb().lists[ANA_ID]?.items.find((i) => i.name === 'Esponja');
  const cachedSponge = () => {
    const cache = JSON.parse(localStorage.getItem(SHOPPER_KEYS.cache) ?? '{}') as { data?: { items?: { name: string; quantity: number }[] } };
    return cache.data?.items?.find((i) => i.name === 'Esponja')?.quantity;
  };
  /** O dono muda a quantidade da Esponja; a releitura de 10 s do comprador traz a mudança. */
  async function ownerSetsSponge(quantity: number) {
    setMockSessionUserId(ANA_ID);
    expect(mockApplyListOps([{ op: 'item.update', id: sponge()?.id, quantity } as never])).toMatchObject({ ok: true });
    setMockSessionUserId(null);
    for (let t = 0; t < 12 && cachedSponge() !== quantity; t++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    expect(cachedSponge()).toBe(quantity);
  }

  it('quem recebeu o link soma pela voz, o dono muda a quantidade depois e o Desfazer subtrai só a soma (5 − 2 = 3)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openShopper();
    expect(sponge()?.quantity).toBe(1);
    await speak('dois pacotes de esponja');
    await add();
    await waitFor(() => expect(sponge()?.quantity).toBe(3), { timeout: 4000 });
    await ownerSetsSponge(5);
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(sponge()?.quantity).toBe(3), { timeout: 4000 });
    expect(sponge()).toMatchObject({ shopperMarked: true, shopperNickname: 'Bia' });
    expect(status()).toBe('Desfeito: os itens falados saíram da lista.');
  });

  it('quem recebeu o link soma, o dono reduz para 1 (abaixo do que a voz somou): o Desfazer não mexe e avisa', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openShopper();
    await speak('dois pacotes de esponja');
    await add();
    await waitFor(() => expect(sponge()?.quantity).toBe(3), { timeout: 4000 });
    await ownerSetsSponge(1);
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(status()).toBe('Desfeito. O Esponja foi alterado depois; confira a quantidade.');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(sponge()?.quantity).toBe(1);
  });

  it('sem suporte de voz: sem botão, com a dica; digitar e adicionar mantém o foco no campo; nada rouba o foco depois', async () => {
    uninstallFakeSpeech();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { lists } = await openOwner();
    expect(screen.queryByRole('button', { name: 'Falar os itens' })).not.toBeInTheDocument();
    expect(screen.getByText('Seu navegador não reconhece voz; digite o item.')).toBeInTheDocument();
    const field = screen.getByRole('combobox', { name: 'Adicionar item' });
    await userEvent.type(field, 'Leite{Enter}');
    await waitFor(() => expect(live(lists).some((i) => i.name === 'Leite')).toBe(true), { timeout: 3000 });
    expect(document.activeElement).toBe(field);
    (document.activeElement as HTMLElement).blur();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(document.activeElement).toBe(document.body);
  });

  it('[QA-50] "Desfazer" devolve o foco ao microfone', async () => {
    await openOwner();
    await speak('dois quilos de arroz');
    await add();
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Falar os itens' }));
  });

  it('[QA-50] "Usar a voz" (o aviso some): o foco vai ao microfone ("Parar de ouvir"), não ao <body>', async () => {
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    // hoje: o botão "Usar a voz" sai da tela e o foco cai no <body> (accept() não chama focusBack)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Parar de ouvir' }));
  });

  it('[QA-57] quando o "Desfazer" some sozinho (10 s), o foco não pula para o microfone se a pessoa já tinha saído dele', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openOwner();
    await speak('dois quilos de arroz');
    await add();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Falar os itens' }));
    // a pessoa toca em outro lugar da página (sem campo): o foco vai para o <body> e ela rola a tela
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_500);
    });
    expect(screen.queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument();
    // hoje: o foco pula para o microfone 10 s depois, sem a pessoa pedir (e a tela rola até ele)
    expect(document.activeElement).toBe(document.body);
  });
});
