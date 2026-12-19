import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Markdown } from './components/Markdown';
import { PATHS } from './lib/access';
import { api } from './lib/api';
import type { AdminMessage, AdminUser, AuditEntry } from './lib/api-types';
import { Link, RouterProvider } from './lib/router';
import { ADMIN, ANA, renderApp } from './test/render';

/*
 * Testes ADVERSARIAIS do front (QA/segurança — docs/reviews/p0-p1.md).
 * Dados vindos do servidor (username, apelido, mensagem, resposta) podem conter HTML
 * de um atacante: o React precisa mostrar como TEXTO, sem criar elementos nem handlers.
 */

const XSS = [
  '<img src=x onerror="window.__pwned=1">',
  '<script>window.__pwned=1</script>',
  '<svg onload="window.__pwned=1"></svg>',
  '<a href="javascript:window.__pwned=1">clique</a>',
  '"><iframe src=javascript:alert(1)>',
];

declare global {
  interface Window {
    __pwned?: number;
  }
}

/** Nenhum elemento perigoso nem atributo on* foi criado a partir dos dados. */
function expectNoInjectedDom(container: HTMLElement = document.body) {
  expect(container.querySelector('script, iframe, svg[onload], img[onerror], object, embed')).toBeNull();
  for (const el of Array.from(container.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      expect(attr.name.startsWith('on'), `atributo ${attr.name} em <${el.tagName.toLowerCase()}>`).toBe(false);
      if (attr.name === 'href' || attr.name === 'src') expect(attr.value).not.toMatch(/^\s*(javascript|data|vbscript):/i);
    }
  }
  expect(window.__pwned).toBeUndefined();
}

describe('ADV-FRONT · XSS no painel do administrador', () => {
  const users: AdminUser[] = XSS.map((u, i) => ({
    id: `u${i}`, username: u, role: 'user', status: i % 2 ? 'pending' : 'active', disabledReason: null,
    createdAt: '2026-12-01T12:00:00Z', lastSeenAt: null,
  }));
  const messages: AdminMessage[] = XSS.map((m, i) => ({
    id: `m${i}`, nickname: m, senderUsername: m, message: `${m} mensagem ${i}`, status: 'open', reply: null, repliedAt: null,
    createdAt: '2026-12-18T16:00:00Z',
  }));
  const audit: AuditEntry[] = XSS.map((u, i) => ({
    id: String(i + 1), event: 'login_fail', actorId: null, targetId: `u${i}`, createdAt: '2026-12-19T07:58:00Z',
    actorUsername: u, targetUsername: u, targetIsAdmin: i === 0, ipTag: '<b>tag</b>',
  }));

  function mockAdmin() {
    vi.spyOn(api.admin, 'listUsers').mockResolvedValue({ ok: true, data: users });
    vi.spyOn(api.admin, 'audit').mockResolvedValue({ ok: true, data: audit });
    vi.spyOn(api.admin, 'messages').mockResolvedValue({ ok: true, data: messages });
  }

  it('usernames maliciosos na lista de usuários aparecem como texto', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    const list = await screen.findByRole('list', { name: 'Usuários' });
    for (const u of XSS) expect((await within(list).findAllByText(u)).length).toBeGreaterThan(0);
    expectNoInjectedDom();
  });

  it('histórico de segurança com usernames/ipTag maliciosos não injeta HTML', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('tab', { name: /Segurança/ }));
    await screen.findByRole('list', { name: 'Histórico de segurança' });
    expectNoInjectedDom();
  });

  it('mensagens e apelidos maliciosos aparecem como texto', async () => {
    mockAdmin();
    renderApp(PATHS.admin, { profile: ADMIN });
    await userEvent.click(await screen.findByRole('tab', { name: /Mensagens/ }));
    expect(await screen.findByText(`${XSS[0]} mensagem 0`)).toBeInTheDocument();
    expectNoInjectedDom();
  });
});

describe('ADV-FRONT · XSS em "Fale com o administrador" (resposta do admin)', () => {
  it('resposta maliciosa do admin aparece como texto para o usuário', async () => {
    vi.spyOn(api.contact, 'myMessages').mockResolvedValue({
      ok: true,
      data: XSS.map((x, i) => ({ id: `m${i}`, nickname: x, message: `oi ${i}`, status: 'answered', reply: x, repliedAt: '2026-12-19T09:00:00Z', createdAt: '2026-12-19T08:00:00Z' })),
    });
    renderApp(PATHS.contact, { profile: ANA });
    await waitFor(() => expect(screen.getAllByText(XSS[1] as string).length).toBeGreaterThan(0));
    expectNoInjectedDom();
  });
});

describe('ADV-FRONT · renderizador de Markdown (textos legais)', () => {
  it('HTML no texto vira texto; links perigosos não viram <a>', () => {
    const md = [
      '# Título <script>window.__pwned=1</script>',
      '',
      'Parágrafo com <img src=x onerror=alert(1)> e **negrito <b>x</b>**.',
      '',
      '- [js](javascript:alert(1)) [JS maiúsculo](JaVaScRiPt:alert(1)) [data](data:text/html,<script>alert(1)</script>)',
      '- [vb](vbscript:msgbox) [protocolo relativo](//evil.example) [barra invertida](/\\evil.example) [http](http://inseguro.example)',
      '- [ok interno](/termos) [ok externo](https://www.gov.br/anpd)',
      '',
      '| a | b |',
      '|---|---|',
      '| <iframe src=x> | [x](javascript:void(0)) |',
    ].join('\n');
    const { container } = render(
      <RouterProvider>
        <Markdown source={md} />
      </RouterProvider>,
    );
    expectNoInjectedDom(container);
    const hrefs = Array.from(container.querySelectorAll('a')).map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(['/termos', 'https://www.gov.br/anpd']);
    expect(container.textContent).toContain('<script>window.__pwned=1</script>');
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('link externo abre com rel="noopener noreferrer" (sem acesso a window.opener)', () => {
    const { container } = render(
      <RouterProvider>
        <Markdown source="[ANPD](https://www.gov.br/anpd)" />
      </RouterProvider>,
    );
    const a = container.querySelector('a');
    expect(a?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('ADV-FRONT · navegação interna não vira redirecionamento aberto', () => {
  it.each(['//evil.example/x', 'javascript:alert(1)', 'https://evil.example', '/\\evil.example', '/ok\u0000x', 'data:text/html,x'])(
    'Link para %j cai em "/"',
    (to) => {
      const { container } = render(
        <RouterProvider>
          <Link to={to}>ir</Link>
        </RouterProvider>,
      );
      expect(container.querySelector('a')?.getAttribute('href')).toBe('/');
    },
  );
});
