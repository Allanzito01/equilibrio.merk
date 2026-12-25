import { describe, expect, it } from 'vitest';
import type { Purchase, PurchaseItem } from '../api-types';
import { buildReceipt, cleanText, receiptFileName, receiptTitle } from './model';
import { columns, receiptLines, receiptText, wrap } from './text';

const line = (name: string, quantity: number, unit: PurchaseItem['unit'], price: number | null, section: string | null = null): PurchaseItem => ({
  name,
  section,
  quantity,
  unit,
  price_cents: price,
  line_cents: price === null ? 0 : Math.floor((Math.round(quantity * 1000) * price + 500) / 1000),
});

function purchase(items: PurchaseItem[], extra: Partial<Purchase> = {}): Purchase {
  return {
    id: '33000000-0000-4000-8000-000000000099',
    listName: 'Compra do mês',
    finishedAt: '2026-12-05T11:00:00.000Z', // 08:00 em São Paulo (TZ dos testes)
    limitCents: null,
    marketId: null,
    marketName: 'Atacadão da Vila',
    items,
    totalCents: items.reduce((sum, i) => sum + i.line_cents, 0),
    ...extra,
  };
}

const width = (s: string) => Array.from(s).length;

describe('texto do cupom', () => {
  it('cupom simples: cabeçalho, itens com qtd × preço, TOTAL, nº de itens e agradecimento', () => {
    const text = receiptText(buildReceipt(purchase([line('Tomate', 1.5, 'kg', 799), line('Banana', 1, 'duzia', 690), line('Sal', 1, 'pacote', null)])));
    expect(text).toBe(
      [
        '        equilibrio.merk',
        '       EXTRATO DA COMPRA',
        '--------------------------------',
        'Mercado: Atacadão da Vila',
        'Lista: Compra do mês',
        'Data: 05/12/2026 08:00',
        '--------------------------------',
        'QTD × PREÇO                VALOR',
        'Tomate',
        '  1,5 kg × R$ 7,99      R$ 11,99',
        'Banana',
        '  1 dúzia × R$ 6,90      R$ 6,90',
        'Sal',
        '  1 pacote · sem preço         —',
        '--------------------------------',
        'TOTAL                   R$ 18,89',
        'Itens                    3 itens',
        '--------------------------------',
        '   Obrigado pela preferência!',
        '     Não é documento fiscal',
      ].join('\n'),
    );
  });

  it('formata em BRL com milhar e alinha todos os valores na coluna 32', () => {
    const r = buildReceipt(purchase([line('Televisão', 1, 'un', 349_990), line('Arroz', 2, 'pacote', 2290)], { limitCents: 300_000 }));
    const lines = receiptLines(r).map((l) => l.text);
    expect(lines).toContain('  1 un × R$ 3.499,90 R$ 3.499,90');
    expect(lines).toContain('TOTAL'.padEnd(21) + 'R$ 3.545,70');
    expect(lines).toContain('Limite'.padEnd(21) + 'R$ 3.000,00');
    expect(lines).toContain('passou do limite'.padStart(32));
    for (const text of lines.filter((t) => /R\$ [\d.]+,\d\d$/.test(t))) expect(width(text)).toBe(32);
    // Espaço comum (não o U+00A0 do Intl) para colar em qualquer app.
    expect(receiptText(r)).not.toMatch(/\u00a0/);
  });

  it('subtotal por sublista quando há mais de um grupo', () => {
    const r = buildReceipt(
      purchase([line('Arroz', 1, 'pacote', 2390), line('Sabão', 1, 'un', 4190, 'Limpeza'), line('Esponja', 2, 'pacote', 349, 'Limpeza')]),
    );
    expect(r.groups.map((g) => [g.name, g.subtotalCents])).toEqual([
      [null, 2390],
      ['Limpeza', 4888],
    ]);
    const text = receiptText(r);
    expect(text).toContain('» SEM SUBLISTA\nArroz');
    expect(text).toContain('Subtotal Sem sublista   R$ 23,90');
    expect(text).toContain('» LIMPEZA\nSabão');
    expect(text).toContain('Subtotal Limpeza        R$ 48,88');
  });

  it('uma só sublista mostra o nome, sem subtotal repetido', () => {
    const r = buildReceipt(purchase([line('Sabão', 1, 'un', 4190, 'Limpeza')]));
    expect(r.grouped).toBe(true);
    expect(r.showSubtotals).toBe(false);
    expect(receiptText(r)).toContain('» LIMPEZA');
    expect(receiptText(r)).not.toContain('Subtotal');
  });

  it('quebra nomes longos por palavra e corta palavras maiores que a linha; nenhuma linha passa de 32', () => {
    const r = buildReceipt(
      purchase(
        [
          line('Sabão em pó concentrado para roupas brancas e coloridas 5 kg', 1, 'un', 4990),
          line('Biscoitorecheadodechocolatecommorangoedoce', 3, 'pacote', 459),
        ],
        { marketName: 'Supermercado Econômico do Bairro de Vila Nova Conceição' },
      ),
    );
    const lines = receiptLines(r).map((l) => l.text);
    for (const text of lines) expect(width(text)).toBeLessThanOrEqual(32);
    expect(lines).toContain('Sabão em pó concentrado para');
    expect(lines).toContain('roupas brancas e coloridas 5 kg');
    expect(lines).toContain('Biscoitorecheadodechocolatecommo');
    expect(lines).toContain('rangoedoce');
    expect(lines).toContain('Mercado: Supermercado Econômico');
  });

  it('wrap e columns: casos de borda', () => {
    expect(wrap('', 10)).toEqual(['']);
    expect(wrap('ab abcdefghijkl', 6)).toEqual(['ab abc', 'defghi', 'jkl']);
    expect(columns('Total', 'R$ 1,00', 14)).toEqual(['Total  R$ 1,00']);
    // Não cabe na mesma linha: o valor desce, alinhado à direita.
    expect(columns('  2 bandeja × R$ 99.999,99', 'R$ 199.999,98', 32)).toEqual(['  2 bandeja × R$ 99.999,99', '   R$ 199.999,98'.padStart(32)]);
  });

  it('tira caracteres de controle e de direção dos nomes', () => {
    expect(cleanText('Ar\u202Eroz\n\t 5\u0000kg\u2066')).toBe('Ar roz 5 kg');
    const r = buildReceipt(purchase([line('Leite\u202E', 1, 'L', 499)], { listName: 'Feira\u0007' }));
    const bad = Array.from(receiptText(r)).filter((c) => {
      const n = c.codePointAt(0) ?? 0;
      return (n < 0x20 && n !== 0x0a) || (n >= 0x202a && n <= 0x202e);
    });
    expect(bad).toEqual([]);
    expect(r.listName).toBe('Feira');
  });

  it('marca negrito na marca e no TOTAL; título e nome do arquivo', () => {
    const r = buildReceipt(purchase([line('Ovos', 1, 'duzia', 1190)], { marketName: null }));
    expect(receiptLines(r).filter((l) => l.strong).map((l) => l.text.trim())).toEqual(['equilibrio.merk', 'TOTAL                   R$ 11,90']);
    expect(receiptText(r)).toContain('Mercado: não informado');
    expect(receiptTitle(r)).toBe('Extrato · Compra do mês');
    expect(receiptFileName(r)).toBe('extrato-2026-12-05.png');
  });
});
