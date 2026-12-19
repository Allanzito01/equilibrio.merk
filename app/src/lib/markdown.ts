/*
 * Parser de Markdown MÍNIMO e seguro, para os textos legais do próprio repositório.
 * Gera uma árvore de dados (sem HTML): o componente <Markdown> transforma em elementos React,
 * então nada é inserido como HTML cru (sem dangerouslySetInnerHTML). HTML no texto aparece
 * como texto; comentários <!-- --> (notas internas) são removidos.
 *
 * Suporta: # títulos, parágrafos, listas (- e 1.) com aninhamento por recuo, tabelas |,
 * linha horizontal ---, **negrito**, *itálico*, `código` e [links](destino).
 */

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'code'; text: string }
  | { type: 'link'; href: string; children: Inline[] };

export interface ListItem {
  children: Inline[];
  sublist?: ListBlock;
}

export interface ListBlock {
  type: 'list';
  ordered: boolean;
  start: number;
  items: ListItem[];
}

export type Block =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; children: Inline[]; text: string }
  | { type: 'paragraph'; children: Inline[] }
  | ListBlock
  | { type: 'table'; header: Inline[][]; rows: Inline[][][] }
  | { type: 'hr' };

export function stripComments(md: string): string {
  return md.replace(/<!--[\s\S]*?-->/g, '');
}

// ---------- inline ----------

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: buf });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const rest = src.slice(i);
    if (rest.startsWith('`')) {
      const end = src.indexOf('`', i + 1);
      if (end > i) {
        flush();
        out.push({ type: 'code', text: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (rest.startsWith('**')) {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: 'strong', children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (rest.startsWith('[')) {
      const m = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
      if (m) {
        flush();
        out.push({ type: 'link', href: m[2] as string, children: parseInline(m[1] as string) });
        i += m[0].length;
        continue;
      }
    }
    if ((rest.startsWith('*') || rest.startsWith('_')) && !rest.startsWith('**')) {
      const mark = rest[0] as string;
      const prev = i === 0 ? ' ' : (src[i - 1] as string);
      const end = src.indexOf(mark, i + 1);
      if (end > i + 1 && /[\s(]/.test(prev) && src[i + 1] !== ' ') {
        flush();
        out.push({ type: 'em', children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    buf += src[i];
    i += 1;
  }
  flush();
  return out;
}

export function inlineText(nodes: Inline[]): string {
  return nodes
    .map((n) => (n.type === 'text' || n.type === 'code' ? n.text : inlineText(n.children)))
    .join('');
}

// ---------- blocos ----------

const LIST_RE = /^(\s*)([-*]|\d+\.)\s+(.*)$/;

function parseList(lines: string[], start: number, indent: number): { block: ListBlock; next: number } {
  const first = LIST_RE.exec(lines[start] as string);
  const ordered = /\d/.test(first?.[2] ?? '');
  const block: ListBlock = { type: 'list', ordered, start: ordered ? parseInt(first?.[2] ?? '1', 10) : 1, items: [] };
  let i = start;
  while (i < lines.length) {
    const line = lines[i] as string;
    const m = LIST_RE.exec(line);
    if (!m) {
      // continuação do item anterior (linha recuada)
      if (line.trim() && /^\s+/.test(line) && block.items.length) {
        const last = block.items[block.items.length - 1] as ListItem;
        last.children.push({ type: 'text', text: ' ' }, ...parseInline(line.trim()));
        i += 1;
        continue;
      }
      break;
    }
    const lineIndent = (m[1] as string).length;
    if (lineIndent < indent) break;
    if (lineIndent > indent) {
      const last = block.items[block.items.length - 1];
      if (!last) break;
      const sub = parseList(lines, i, lineIndent);
      last.sublist = sub.block;
      i = sub.next;
      continue;
    }
    block.items.push({ children: parseInline(m[3] as string) });
    i += 1;
  }
  return { block, next: i };
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => parseInline(c.trim()));

export function parseMarkdown(md: string): Block[] {
  const lines = stripComments(md).replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const children = parseInline((heading[2] as string).trim());
      blocks.push({ type: 'heading', level: (heading[1] as string).length as 1 | 2 | 3 | 4, children, text: inlineText(children) });
      i += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }
    if (trimmed.startsWith('|')) {
      const rows: string[] = [];
      while (i < lines.length && (lines[i] as string).trim().startsWith('|')) {
        rows.push(lines[i] as string);
        i += 1;
      }
      const isSeparator = (r: string) => /^\|?\s*:?-{2,}/.test(r.trim());
      const header = splitRow(rows[0] as string);
      const body = rows.slice(1).filter((r) => !isSeparator(r)).map(splitRow);
      blocks.push({ type: 'table', header, rows: body });
      continue;
    }
    if (LIST_RE.test(line)) {
      const { block, next } = parseList(lines, i, (LIST_RE.exec(line)?.[1] ?? '').length);
      blocks.push(block);
      i = next;
      continue;
    }
    const para: string[] = [];
    while (i < lines.length) {
      const l = lines[i] as string;
      const t = l.trim();
      if (!t || /^#{1,4}\s/.test(t) || /^(-{3,}|\*{3,})$/.test(t) || t.startsWith('|') || LIST_RE.test(l)) break;
      para.push(t);
      i += 1;
    }
    blocks.push({ type: 'paragraph', children: parseInline(para.join(' ')) });
  }
  return blocks;
}

// ---------- links ----------

export type SafeLink = { kind: 'internal'; to: string } | { kind: 'external'; href: string } | { kind: 'none' };

/** Destinos relativos dos textos legais → rotas do app. */
const INTERNAL_ALIASES: Record<string, string> = {
  'politica-privacidade': '/politica',
  'politica-privacidade.md': '/politica',
  'termos-uso': '/termos',
  'termos-uso.md': '/termos',
};

/** Só permite https:, mailto: e caminhos internos conhecidos/iniciados por "/". Nada de javascript:, data: etc. */
export function resolveLink(href: string): SafeLink {
  const h = href.trim();
  const alias = INTERNAL_ALIASES[h];
  if (alias) return { kind: 'internal', to: alias };
  if (/^\/(?!\/)[^\\\s]*$/.test(h)) return { kind: 'internal', to: h };
  if (/^https:\/\/[^\s]+$/i.test(h) || /^mailto:[^\s@]+@[^\s@]+$/i.test(h)) return { kind: 'external', href: h };
  return { kind: 'none' };
}
