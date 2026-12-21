import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { PASS, installFakeSpeech, loginOk, say, skipCookieNotice } from './support/helpers';

// QA (docs/reviews/p5.md): o que o a11y.spec.ts não cobre na voz — resumo com erro, dica "sem
// suporte" e a voz na tela de quem recebeu o link — e, num navegador de verdade, que o app não
// chama getUserMedia nem cria MediaRecorder (só a Web Speech API simulada).
const SAMPLE = 'exemplo-de-link-do-comprador-ana-0123456789';

async function audit(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), label).toEqual([]);
}

/** Conta chamadas a getUserMedia e MediaRecorder (o app não deve fazer nenhuma). */
async function watchAudio(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __audio: string[] };
    w.__audio = [];
    const md = navigator.mediaDevices as unknown as Record<string, unknown> | undefined;
    if (md) md.getUserMedia = () => (w.__audio.push('getUserMedia'), Promise.reject(new Error('não')));
    (window as unknown as Record<string, unknown>).MediaRecorder = function () {
      w.__audio.push('MediaRecorder');
    };
  });
}
const audioCalls = (page: Page) => page.evaluate(() => (window as unknown as { __audio: string[] }).__audio);

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`QA P5 · tema ${scheme === 'light' ? 'claro' : 'escuro'}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await skipCookieNotice(page);
    });

    test('dono: resumo com erro de quantidade passa no axe; nenhum áudio próprio; nada da fala no aparelho antes de "Adicionar"', async ({ page }) => {
      await watchAudio(page);
      await installFakeSpeech(page);
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByRole('button', { name: 'Falar os itens' }).click();
      await page.getByRole('button', { name: 'Usar a voz' }).click();
      await say(page, 'eu quero dois quilos de arroz secreto por favor');
      await page.getByRole('button', { name: 'Parar de ouvir' }).click();
      const form = page.getByRole('form', { name: 'Confira os itens falados' });
      await form.waitFor();
      const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
      expect(stored).not.toMatch(/secreto|quero|favor/);
      await form.getByRole('textbox', { name: 'Quantidade' }).fill('abc');
      await form.getByRole('button', { name: 'Adicionar' }).click();
      await expect(form.getByText('Digite um número, por exemplo 2 ou 1,5.')).toBeVisible();
      await audit(page, 'voz/resumo com erro');
      expect(await audioCalls(page)).toEqual([]);
    });

    test('v0.9.2: linha sem nome ("dois quilos e um pacote de café") com o erro no campo do nome passa no axe; Adicionar devolve o foco ao microfone', async ({ page }) => {
      await installFakeSpeech(page);
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await page.getByRole('button', { name: 'Falar os itens' }).click();
      await page.getByRole('button', { name: 'Usar a voz' }).click();
      await say(page, 'dois quilos e um pacote de café');
      await page.getByRole('button', { name: 'Parar de ouvir' }).click();
      const form = page.getByRole('form', { name: 'Confira os itens falados' });
      await form.waitFor();
      const name1 = form.getByRole('textbox', { name: 'Item 1' });
      await expect(name1).toHaveAttribute('aria-invalid', 'true');
      await expect(name1).toHaveAccessibleDescription('Diga ou digite o nome do item.');
      await audit(page, 'voz/linha sem nome');
      await name1.fill('Feijão');
      await form.getByRole('button', { name: 'Adicionar' }).click();
      await expect(page.getByRole('button', { name: 'Falar os itens' })).toBeFocused();
      await expect(page.getByRole('button', { name: 'Desfazer' })).toBeVisible();
      await audit(page, 'voz/desfazer');
    });

    test('sem suporte (sem Web Speech API): sem botão, com a dica, e passa no axe', async ({ page }) => {
      // o Chromium tem webkitSpeechRecognition: tira, como no Firefox
      await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        delete w.SpeechRecognition;
        delete w.webkitSpeechRecognition;
      });
      await loginOk(page, 'ana', PASS);
      await page.getByRole('list', { name: 'Minhas listas' }).getByRole('link', { name: /Compra do mês/ }).click();
      await expect(page.getByText('Seu navegador não reconhece voz; digite o item.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Falar os itens' })).toHaveCount(0);
      await audit(page, 'voz/sem suporte');
    });

    test('quem recebeu o link: aviso do microfone e resumo passam no axe; nenhum áudio próprio', async ({ page }) => {
      await watchAudio(page);
      await installFakeSpeech(page);
      await page.goto(`/compartilhada#c=${SAMPLE}`);
      await page.getByRole('checkbox', { name: 'Tenho 18 anos ou mais.' }).check();
      await page.getByRole('button', { name: 'Continuar' }).click();
      await page.getByRole('heading', { name: 'Compra do mês', level: 1 }).waitFor();
      await page.getByRole('button', { name: 'Falar os itens' }).click();
      await page.getByRole('region', { name: 'Antes de usar a voz' }).waitFor();
      await audit(page, 'compartilhada/voz aviso');
      await page.getByRole('button', { name: 'Usar a voz' }).click();
      await say(page, 'uma dúzia de ovos e meio quilo de queijo');
      await page.getByRole('button', { name: 'Parar de ouvir' }).click();
      await page.getByRole('form', { name: 'Confira os itens falados' }).waitFor();
      await audit(page, 'compartilhada/voz resumo');
      expect(await audioCalls(page)).toEqual([]);
    });
  });
}
