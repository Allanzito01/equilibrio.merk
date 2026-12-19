import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Markdown } from '../components/Markdown';
import { parseMarkdown, resolveLink } from './markdown';
import { RouterProvider } from './router';

const r = (md: string) =>
  render(
    <RouterProvider>
      <Markdown source={md} />
    </RouterProvider>,
  );

describe('parseMarkdown', () => {
  it('títulos, listas aninhadas, numeradas, tabelas e linha', () => {
    const blocks = parseMarkdown('## Título\n\n- a\n  - a1\n- b\n\n1. um\n2. dois\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n---\n');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'list', 'list', 'table', 'hr']);
    const list = blocks[1];
    expect(list?.type === 'list' && list.items[0]?.sublist?.items).toHaveLength(1);
    const ol = blocks[2];
    expect(ol?.type === 'list' && ol.ordered).toBe(true);
  });

  it('remove comentários <!-- --> (notas internas)', () => {
    expect(parseMarkdown('Oi\n<!--\nNOTA SECRETA\n-->\nTchau').map((b) => b.type)).toEqual(['paragraph', 'paragraph']);
    r('Oi\n<!-- NOTA PARA O DONO -->');
    expect(screen.queryByText(/NOTA/)).toBeNull();
  });
});

describe('segurança do Markdown', () => {
  it('HTML no texto aparece como texto, nunca como elemento', () => {
    const { container } = r('<img src=x onerror=alert(1)> <script>alert(1)</script> **ok**');
    expect(container.querySelector('img, script')).toBeNull();
    expect(container).toHaveTextContent('<script>alert(1)</script>');
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'http://inseguro.com', '//evil.com', 'vbscript:x'])('link perigoso "%s" vira texto', (href) => {
    expect(resolveLink(href)).toEqual({ kind: 'none' });
    const { container } = r(`[clique](${href})`);
    expect(container.querySelector('a')).toBeNull();
    expect(container).toHaveTextContent('clique');
  });

  it('links próprios viram rotas; https abre em nova aba com segurança', () => {
    r('[Política](politica-privacidade) e [site](https://exemplo.com.br)');
    expect(screen.getByRole('link', { name: 'Política' })).toHaveAttribute('href', '/politica');
    const ext = screen.getByRole('link', { name: 'site' });
    expect(ext).toHaveAttribute('target', '_blank');
    expect(ext).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('negrito, itálico e código', () => {
    const { container } = r('Texto **forte** e *leve* com `codigo`.');
    expect(container.querySelector('strong')).toHaveTextContent('forte');
    expect(container.querySelector('em')).toHaveTextContent('leve');
    expect(container.querySelector('code')).toHaveTextContent('codigo');
  });
});
