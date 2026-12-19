import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appPath } from '../test/paths';
import { getDeclaration, getNotice, legalBody, readVersion, TERMS_VERSION, withoutButtons } from './legal';

describe('textos legais (docs/legal)', () => {
  it('termsVersion do cadastro = versão escrita em termos-uso.md', () => {
    const file = readFileSync(appPath('..', 'docs', 'legal', 'termos-uso.md'), 'utf8');
    expect(TERMS_VERSION).toBe(readVersion(file));
    expect(TERMS_VERSION).toMatch(/^\d+\.\d+$/);
  });

  it('aviso de cookies vem do avisos.md, sem a linha de botões', () => {
    const notice = withoutButtons(getNotice('aviso-cookies') ?? '');
    expect(notice).toContain('armazenamento essencial');
    expect(notice).not.toContain('[Entendi]');
    expect(notice).not.toMatch(/^---/m);
  });

  it('as três declarações do cadastro existem e não vêm "marcadas"', () => {
    for (const id of ['declaracao-idade', 'declaracao-responsabilidade', 'declaracao-aceite']) {
      const text = getDeclaration(id);
      expect(text, id).toBeTruthy();
      expect(text).not.toContain('☐');
    }
    expect(getDeclaration('declaracao-idade')).toBe('Tenho 18 anos ou mais.');
  });

  it('corpo dos documentos sem notas internas', () => {
    for (const id of ['termos', 'politica'] as const) {
      const body = legalBody(id);
      expect(body).not.toContain('NOTA PARA O DONO');
      expect(body).not.toMatch(/^#\s/m);
    }
  });
});
