import avisosMd from '../../../docs/legal/avisos.md?raw';
import politicaMd from '../../../docs/legal/politica-privacidade.md?raw';
import termosMd from '../../../docs/legal/termos-uso.md?raw';
import { stripComments } from './markdown';

/*
 * Textos legais vêm dos arquivos versionados em docs/legal/ (fonte única, escritos pelo card LGPD).
 * Embutidos no build (?raw): nada é baixado de fora e o texto é o mesmo que está no repositório.
 */

export type LegalDocId = 'termos' | 'politica';

export const LEGAL_DOCS: Record<LegalDocId, { title: string; source: string }> = {
  termos: { title: 'Termos de Uso', source: termosMd },
  politica: { title: 'Política de Privacidade', source: politicaMd },
};

/** Lê "**Versão:** 1.0" do topo do arquivo. */
export function readVersion(md: string): string | null {
  return /\*\*Versão:\*\*\s*([0-9][0-9.]*)/.exec(md)?.[1] ?? null;
}

/** Versão de docs/legal/avisos.md: mudou a versão, o aviso de cookies aparece de novo. */
export const NOTICE_VERSION: string = readVersion(avisosMd) ?? '1.0';

/** Versão dos Termos enviada no cadastro (termsVersion) — sempre a do arquivo publicado. */
export const TERMS_VERSION: string = readVersion(termosMd) ?? '1.0';

/** Corpo do documento sem o título "#" do topo (a página já mostra o título). */
export function legalBody(id: LegalDocId): string {
  return stripComments(LEGAL_DOCS[id].source).replace(/^\s*#\s+[^\n]*\n/, '');
}

/**
 * Trecho de docs/legal/avisos.md identificado por `id` (entre crases no título),
 * até o próximo título do mesmo nível ou linha "---". Sem o título.
 */
export function getNotice(id: string, source: string = avisosMd): string | null {
  const lines = stripComments(source).replace(/\r\n?/g, '\n').split('\n');
  const start = lines.findIndex((l) => /^#{2,4}\s/.test(l) && l.includes(`\`${id}\``));
  if (start === -1) return null;
  const level = (/^(#+)/.exec(lines[start] as string)?.[1] ?? '##').length;
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    const h = /^(#+)\s/.exec(line);
    if ((h && (h[1] as string).length <= level) || /^-{3,}\s*$/.test(line.trim())) break;
    body.push(line);
  }
  return body.join('\n').trim();
}

/** Remove a linha de botões "[Entendi] [Agora não]" de um aviso. */
export function withoutButtons(notice: string): string {
  return notice
    .split('\n')
    .filter((l) => !/^\s*(\[[^\]]+\]\s*)+$/.test(l) || /\]\(/.test(l))
    .join('\n')
    .trim();
}

/** Texto de uma declaração do cadastro, sem o "☐ " do início. */
export function getDeclaration(id: string): string | null {
  const notice = getNotice(id);
  return notice ? notice.replace(/^\s*☐\s*/, '').trim() : null;
}
