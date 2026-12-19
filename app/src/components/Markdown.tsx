import { Fragment, type ReactNode } from 'react';
import { Link } from '../lib/router';
import { parseInline, parseMarkdown, resolveLink, type Block, type Inline, type ListBlock } from '../lib/markdown';

/*
 * Renderiza Markdown como elementos React (sem HTML cru). Usado só com textos do próprio
 * repositório (docs/legal), mas seguro mesmo com texto qualquer: links perigosos viram texto.
 */

interface InlineOptions {
  /** Abre links internos em nova aba (ex.: dentro de um formulário, para não perder o que foi digitado). */
  newTab?: boolean;
}

function renderInline(nodes: Inline[], keyPrefix = '', opts: InlineOptions = {}): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}${index}`;
    switch (node.type) {
      case 'text':
        return <Fragment key={key}>{node.text}</Fragment>;
      case 'strong':
        return <strong key={key}>{renderInline(node.children, `${key}-`, opts)}</strong>;
      case 'em':
        return <em key={key}>{renderInline(node.children, `${key}-`, opts)}</em>;
      case 'code':
        return <code key={key}>{node.text}</code>;
      case 'link': {
        const target = resolveLink(node.href);
        const children = renderInline(node.children, `${key}-`, opts);
        if (target.kind === 'internal' && opts.newTab) {
          return (
            <a key={key} href={target.to} target="_blank" rel="noopener noreferrer">
              {children}
              <span className="sr-only"> (abre em nova aba)</span>
            </a>
          );
        }
        if (target.kind === 'internal') {
          return (
            <Link key={key} to={target.to}>
              {children}
            </Link>
          );
        }
        if (target.kind === 'external') {
          return (
            <a key={key} href={target.href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          );
        }
        return <Fragment key={key}>{children}</Fragment>;
      }
      default:
        return null;
    }
  });
}

function renderList(list: ListBlock, key: string): ReactNode {
  const items = list.items.map((item, i) => (
    <li key={i}>
      {renderInline(item.children)}
      {item.sublist && renderList(item.sublist, `${key}-${i}`)}
    </li>
  ));
  return list.ordered ? (
    <ol key={key} start={list.start}>
      {items}
    </ol>
  ) : (
    <ul key={key}>{items}</ul>
  );
}

function renderBlock(block: Block, index: number, headingOffset: number): ReactNode {
  const key = `b${index}`;
  switch (block.type) {
    case 'heading': {
      const level = Math.min(block.level + headingOffset, 6);
      const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      return <Tag key={key}>{renderInline(block.children)}</Tag>;
    }
    case 'paragraph':
      return <p key={key}>{renderInline(block.children)}</p>;
    case 'list':
      return renderList(block, key);
    case 'hr':
      return <hr key={key} />;
    case 'table':
      return (
        // Tabela larga rola na horizontal: precisa receber foco para rolar pelo teclado.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        <div key={key} className="md-table" role="region" aria-label="Tabela" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {block.header.map((cell, i) => (
                  <th key={i} scope="col">
                    {renderInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, c) => (
                    <td key={c}>{renderInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    default:
      return null;
  }
}

export interface MarkdownProps {
  source: string;
  /** Soma ao nível dos títulos (ex.: 1 transforma "#" em <h2>). */
  headingOffset?: number;
  className?: string;
}

export function Markdown({ source, headingOffset = 0, className }: MarkdownProps) {
  const blocks = parseMarkdown(source);
  return <div className={['md', className].filter(Boolean).join(' ')}>{blocks.map((b, i) => renderBlock(b, i, headingOffset))}</div>;
}

/** Uma linha de Markdown inline (ex.: rótulo de caixa de seleção com link). */
export function MarkdownInline({ source, newTab = false }: { source: string; newTab?: boolean }) {
  return <>{renderInline(parseInline(source), '', { newTab })}</>;
}
