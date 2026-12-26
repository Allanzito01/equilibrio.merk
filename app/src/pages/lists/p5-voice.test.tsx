import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listPath } from '../../lib/access';
import type { ListsSnapshot } from '../../lib/api-types';
import { getNotice, withoutButtons } from '../../lib/legal';
import { emptySnapshot } from '../../lib/lists/ops';
import { loadDb, resetMockDb, SAMPLE_SHARE_CODE, ANA_ID } from '../../lib/mock-store';
import { captureShareCode, forgetShareCode } from '../../lib/share/session';
import { voiceConsentKey } from '../../lib/voice/consent';
import { MAX_LISTEN_MS, SILENCE_MS } from '../../lib/voice/speech';
import { UNDO_MS } from '../../lib/voice/useVoice';
import { FakeRecognition, installFakeSpeech, uninstallFakeSpeech } from '../../test/fake-speech';
import { ANA, FakeListsBackend, renderApp } from '../../test/render';

vi.mock('../../lib/share/client', async () => {
  const { mockShareCall } = await import('../../lib/api-mock');
  return {
    callShare: async (body: Record<string, unknown>) => {
      if (navigator.onLine === false) return { kind: 'network' };
      const r = await mockShareCall(body);
      if (r.body.ok) return { kind: 'ok', data: r.body.data };
      return { kind: 'error', status: r.status, code: r.body.error.code, message: r.body.error.message, opIndex: r.body.error.opIndex ?? null };
    },
  };
});

const id = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const L = id(1);
const SPOKEN = 'dois quilos de arroz, um pacote de café e três leites';

function snapshot(): ListsSnapshot {
  const at = '2026-12-20T10:00:00.000Z';
  const row = { deletedAt: null, createdAt: at, updatedAt: at };
  return {
    ...emptySnapshot(),
    lists: [{ ...row, id: L, name: 'Mercado', limitCents: null, marketId: null, position: 0 }],
    items: [{ ...row, id: id(2), listId: L, sectionId: null, name: 'Arroz', quantity: 1, unit: 'kg', priceCents: null, checked: false, position: 0 }],
  };
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

const exactNotice = () => withoutButtons(getNotice('aviso-microfone') ?? '');
const consentKeys = () => Object.keys({ ...localStorage }).filter((k) => k.startsWith('equilibrio-merk-voz:'));
const items = (lists: FakeListsBackend) => lists.snapshot.items.filter((i) => !i.deletedAt);

async function openOwner() {
  const lists = new FakeListsBackend(snapshot());
  renderApp(listPath(L), { profile: ANA, lists });
  await screen.findByRole('heading', { name: 'Mercado', level: 1 });
  return lists;
}

/** Toca no microfone, aceita o aviso se aparecer, fala e para. */
async function speak(text: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
  const use = screen.queryByRole('button', { name: 'Usar a voz' });
  if (use) await userEvent.click(use);
  await act(async () => {
    FakeRecognition.last().say(text);
  });
  await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
  return screen.findByRole('form', { name: 'Confira os itens falados' });
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  forgetShareCode();
  resetMockDb();
  installFakeSpeech();
});
afterEach(() => {
  vi.useRealTimers();
  uninstallFakeSpeech();
  setOnline(true);
});

describe('D2: botão de microfone', () => {
  it('sem suporte (Firefox): o botão some e aparece a dica', async () => {
    uninstallFakeSpeech();
    await openOwner();
    expect(screen.queryByRole('button', { name: 'Falar os itens' })).not.toBeInTheDocument();
    expect(screen.getByText('Seu navegador não reconhece voz; digite o item.')).toBeInTheDocument();
  });

  it('com webkitSpeechRecognition (Chrome/Safari): o botão fica ao lado de "Adicionar item"', async () => {
    installFakeSpeech(true);
    await openOwner();
    const form = screen.getByRole('form', { name: 'Novo item' });
    expect(within(form).getByRole('button', { name: 'Falar os itens' })).toBeInTheDocument();
    expect(screen.queryByText('Seu navegador não reconhece voz; digite o item.')).not.toBeInTheDocument();
  });
});

describe('D3: aviso de primeiro uso', () => {
  it('mostra o aviso-microfone (texto exato) antes de ligar; "Agora não" não liga o microfone', async () => {
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    const notice = screen.getByRole('region', { name: 'Antes de usar a voz' });
    const flat = (s: string) => s.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
    const paragraphs = exactNotice().split(/\n\s*\n/).map(flat).filter(Boolean);
    expect(paragraphs[0]).toBe('Antes de usar a voz');
    expect(paragraphs.length).toBeGreaterThanOrEqual(3);
    for (const p of paragraphs) expect(flat(notice.textContent ?? '')).toContain(p);
    expect(within(notice).getByRole('heading', { name: 'Antes de usar a voz' })).toHaveFocus();
    await userEvent.click(within(notice).getByRole('button', { name: 'Agora não' }));
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(consentKeys()).toEqual([]);
    // de novo: o aviso volta (só "Usar a voz" fica guardado)
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    expect(FakeRecognition.instances).toHaveLength(1);
    expect(FakeRecognition.last()).toMatchObject({ lang: 'pt-BR', started: true, interimResults: true });
    expect(consentKeys()).toHaveLength(1);
    expect(localStorage.getItem(consentKeys()[0] as string)).toBe('1');
  });

  it('com a escolha guardada, o toque liga direto, sem aviso', async () => {
    const first = renderApp(listPath(L), { profile: ANA, lists: new FakeListsBackend(snapshot()) });
    await userEvent.click(await screen.findByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
    first.unmount();
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    expect(screen.queryByRole('region', { name: 'Antes de usar a voz' })).not.toBeInTheDocument();
    expect(FakeRecognition.last().started).toBe(true);
  });
});

describe('D2/D5/D6: ouvir → conferir → adicionar → desfazer (dono)', () => {
  it('"Ouvindo…" no aria-live, provisório só na tela, resumo editável e nada entra sem "Adicionar"', async () => {
    const lists = await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    expect(screen.getByText(/^Ouvindo… fale os itens/)).toHaveAttribute('aria-live', 'polite');
    await act(async () => {
      FakeRecognition.last().say('dois quilos', false);
    });
    expect(screen.getByTestId('voice-interim')).toHaveTextContent('“dois quilos”');
    await act(async () => {
      FakeRecognition.last().say(SPOKEN);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
    const review = await screen.findByRole('form', { name: 'Confira os itens falados' });
    expect(screen.getByText(/^Entendi: Arroz 2 kg · Café 1 pacote · Leites 3 un\./)).toBeInTheDocument();
    expect(items(lists)).toHaveLength(1); // nada entrou ainda
    // corrige e tira linhas
    const names = within(review).getAllByLabelText(/^Item \d$/) as HTMLInputElement[];
    expect(names.map((n) => n.value)).toEqual(['Arroz', 'Café', 'Leites']);
    await userEvent.clear(names[2] as HTMLInputElement);
    await userEvent.type(names[2] as HTMLInputElement, 'Leite');
    const qty = within(review).getAllByLabelText('Quantidade')[2] as HTMLInputElement;
    await userEvent.clear(qty);
    await userEvent.type(qty, '6');
    await userEvent.click(within(review).getByRole('button', { name: 'Tirar o item 2' }));
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(items(lists).map((i) => `${i.name} ${i.quantity} ${i.unit}`)).toEqual(['Arroz 3 kg', 'Leite 6 un']));
    expect(screen.getByText('2 itens adicionados (1 somado a um item que já estava na lista).')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(items(lists).map((i) => `${i.name} ${i.quantity} ${i.unit}`)).toEqual(['Arroz 1 kg']));
    expect(screen.getByText('Desfeito: os itens falados saíram da lista.')).toBeInTheDocument();
  });

  it('quantidade inválida no resumo: avisa e não adiciona', async () => {
    const lists = await openOwner();
    const review = await speak('meio quilo de presunto');
    const qty = within(review).getByLabelText('Quantidade');
    await userEvent.clear(qty);
    await userEvent.type(qty, '0');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    expect(screen.getByText('Corrija os itens marcados antes de adicionar.')).toBeInTheDocument();
    expect(items(lists)).toHaveLength(1);
    await userEvent.click(within(review).getByRole('button', { name: 'Cancelar' }));
    expect(screen.getByText('Nada foi adicionado.')).toBeInTheDocument();
  });

  it('o "Desfazer" some depois de 10 s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openOwner();
    const review = await speak('arroz');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_MS + 50);
    });
    expect(screen.queryByRole('button', { name: 'Desfazer' })).not.toBeInTheDocument();
  });

  it('QA-50: o foco volta ao microfone quando o "Desfazer" some (se estava nele)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openOwner();
    const review = await speak('arroz');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Falar os itens' }));
    screen.getByRole('button', { name: 'Desfazer' }).focus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UNDO_MS + 50);
    });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Falar os itens' }));
  });

  it('QA-48: pedaço só com quantidade vira linha sem nome, marcada; só entra depois de ganhar nome', async () => {
    const lists = await openOwner();
    const review = await speak('um quilo e dois pacotes de café');
    const name = within(review).getByRole('textbox', { name: 'Item 1' });
    expect(name).toHaveValue('');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription('Diga ou digite o nome do item.');
    expect(document.querySelector('.voice__status')?.textContent).toContain('Falta o nome de um item.');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    expect(screen.getByRole('form', { name: 'Confira os itens falados' })).toBeInTheDocument();
    await userEvent.type(name, 'Feijão');
    expect(name).not.toHaveAttribute('aria-invalid');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    await waitFor(() => expect(items(lists).map((i) => `${i.name} ${i.quantity} ${i.unit}`).sort()).toEqual(['Arroz 1 kg', 'Café 2 pacote', 'Feijão 1 kg']), { timeout: 4000 });
  });

  it('QA-54: pausa entre o nome e a quantidade (dois resultados do reconhecedor): a quantidade fica com o nome', async () => {
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      FakeRecognition.last().say('feijão');
      FakeRecognition.last().say('dois quilos');
      FakeRecognition.last().say('frango um quilo');
    });
    await userEvent.click(screen.getByRole('button', { name: 'Parar de ouvir' }));
    await screen.findByRole('form', { name: 'Confira os itens falados' });
    expect(document.querySelector('.voice__status')?.textContent).toBe('Entendi: Feijão 2 kg · Frango 1 kg. Confira e toque em "Adicionar".');
  });

  it('QA-49: Desfazer não mexe num item somado que mudou de unidade depois e avisa', async () => {
    const lists = await openOwner();
    const review = await speak('dois quilos de arroz');
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Editar Arroz' }));
    const editor = within(screen.getByRole('form', { name: 'Editar o item Arroz' }));
    await userEvent.selectOptions(editor.getByLabelText('Unidade'), 'g');
    const qty = editor.getByLabelText('Quantidade');
    await userEvent.clear(qty);
    await userEvent.type(qty, '3000');
    await userEvent.click(editor.getByRole('button', { name: 'Salvar item' }));
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(document.querySelector('.voice__status')?.textContent).toBe('Desfeito. O Arroz foi alterado depois; confira a quantidade.');
    await waitFor(() => expect(items(lists).find((i) => i.id === id(2))).toMatchObject({ quantity: 3000, unit: 'g' }), { timeout: 4000 });
  });

  it('sem internet: adicionar e desfazer entram na fila e saem quando a conexão volta', async () => {
    const lists = await openOwner();
    const review = await speak('um pacote de café');
    setOnline(false);
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    expect(lists.sent.flat()).toEqual([]);
    setOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    // Grupos automáticos: café cria "Mercearia"; o Desfazer apaga o item e a sublista que ficou vazia.
    await waitFor(() => expect(lists.sent.flat().map((o) => o.op)).toEqual(['section.create', 'item.create', 'item.delete', 'section.delete']));
    expect(items(lists).map((i) => i.name)).toEqual(['Arroz']);
  });

  it('para sozinho depois de 8 s sem fala e de 60 s no total', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SILENCE_MS + 10);
    });
    expect(FakeRecognition.last().stopped).toBe(1);
    expect(screen.getByText('Não ouvi nada. Toque no microfone e tente de novo, ou digite o item.')).toBeInTheDocument();
    // falando sem parar: o teto de 60 s encerra
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    for (let t = 0; t < MAX_LISTEN_MS; t += 5_000) {
      await act(async () => {
        FakeRecognition.last().say('arroz', false);
        await vi.advanceTimersByTimeAsync(5_000);
      });
    }
    expect(FakeRecognition.last().stopped).toBe(1);
  });

  it('microfone bloqueado: mensagem simples e nada entra', async () => {
    const lists = await openOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Falar os itens' }));
    await userEvent.click(screen.getByRole('button', { name: 'Usar a voz' }));
    await act(async () => {
      FakeRecognition.last().fail('not-allowed');
    });
    expect(screen.getByText('O microfone não foi liberado. Libere nas configurações do navegador ou digite o item.')).toBeInTheDocument();
    expect(items(lists)).toHaveLength(1);
  });
});

describe('D7: privacidade', () => {
  it('nada de getUserMedia/MediaRecorder; o texto falado não vai para o aparelho nem para o console', async () => {
    const getUserMedia = vi.fn();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const recorder = vi.fn();
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder = recorder;
    const logs: string[] = [];
    for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
    const lists = await openOwner();
    const review = await speak('frase secreta de teste com goiabada');
    expect(within(review).getAllByLabelText(/^Item \d$/)).toHaveLength(1);
    const dump = () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    expect(dump()).not.toMatch(/secreta|goiabada/i);
    await userEvent.click(within(review).getByRole('button', { name: 'Cancelar' }));
    expect(dump()).not.toMatch(/secreta|goiabada/i);
    expect(logs.join('\n')).not.toMatch(/secreta|goiabada/i);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(recorder).not.toHaveBeenCalled();
    expect(lists.sent.flat()).toEqual([]);
    delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
  });
});

describe('quem recebeu o link (Parte 4)', () => {
  it('aviso guardado por sessão; falar → conferir → adicionar → desfazer pela função share', async () => {
    window.history.replaceState(null, '', `/compartilhada#c=${SAMPLE_SHARE_CODE}`);
    captureShareCode();
    renderApp('/compartilhada');
    await screen.findByRole('heading', { name: 'Você recebeu uma lista de compras' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }));
    await userEvent.click(screen.getByRole('button', { name: 'Continuar' }));
    await screen.findByRole('heading', { name: 'Compra do mês', level: 1 });
    const review = await speak('duas caixas de leite e meio quilo de queijo');
    const session = JSON.parse(localStorage.getItem('equilibrio-merk-shared-session') ?? '{}') as { localId: string };
    expect(localStorage.getItem(voiceConsentKey(`shopper:${session.localId}`))).toBe('1');
    expect(consentKeys()).toEqual([voiceConsentKey(`shopper:${session.localId}`)]);
    await userEvent.click(within(review).getByRole('button', { name: 'Adicionar' }));
    const live = () => (loadDb().lists[ANA_ID]?.items ?? []).filter((i) => !i.deletedAt).map((i) => `${i.name} ${i.quantity} ${i.unit}`);
    await waitFor(() => expect(live()).toEqual(expect.arrayContaining(['Leite 2 caixa', 'Queijo 0.5 kg'])), { timeout: 4000 });
    await userEvent.click(screen.getByRole('button', { name: 'Desfazer' }));
    await waitFor(() => expect(live().some((x) => x.startsWith('Leite') || x.startsWith('Queijo'))).toBe(false), { timeout: 4000 });
  });
});
