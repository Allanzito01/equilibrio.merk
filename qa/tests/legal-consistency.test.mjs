// @ts-check
// Os textos legais (docs/legal) prometem coisas concretas: números, prazos,
// eventos registrados, "gratuito", "não pedimos dados". Este teste confere cada
// promessa contra o código que a cumpre — se alguém mudar um lado, quebra aqui.
// Relatório: docs/reviews/p0-p1.md (seção "Textos legais x sistema").
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { finding } from './support/finding.mjs';
import { USER_MIN_PASSWORD, ADMIN_MIN_PASSWORD, MESSAGE_MAX } from '../../supabase/functions/_shared/validate.js';
import { CURRENT_TERMS_VERSION } from '../../supabase/functions/_shared/handlers/register.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (/** @type {string} */ p) => readFileSync(join(root, p), 'utf8');
/** Texto que o usuário vê: sem os comentários <!-- nota para o dono -->. @param {string} md */
const visible = (md) => md.replace(/<!--[\s\S]*?-->/g, '');
/** Normaliza espaços e tira negrito, para buscar frases. @param {string} s */
const flat = (s) => s.replace(/\*\*/g, '').replace(/\s+/g, ' ');

const termos = flat(visible(read('docs/legal/termos-uso.md')));
const politica = flat(visible(read('docs/legal/politica-privacidade.md')));
const avisos = flat(visible(read('docs/legal/avisos.md')));
const sql = read('supabase/migrations/0003_login_attempts.sql') + read('supabase/migrations/0005_jobs.sql') + read('supabase/migrations/0007_edge_support.sql');
const auditSql = read('supabase/migrations/0002_audit_log.sql');

describe('LEGAL-1 · promessas centrais do dono', () => {
  it('Termos: o sistema é GRATUITO e sem anúncios', () => {
    assert.match(termos, /O equilibrio\.merk é gratuito/);
    assert.match(termos, /Não há anúncios/);
  });

  it('Termos e Política: não pedimos dados pessoais (nome, e-mail, telefone, CPF, endereço)', () => {
    assert.match(termos, /Não pedimos nome verdadeiro, e-mail, telefone, CPF, endereço/);
    assert.match(politica, /não pedimos dados pessoais/);
  });

  it('…e o sistema de fato não coleta: o cadastro só aceita usuário, senha e as caixas', () => {
    const reg = read('supabase/functions/_shared/handlers/register.js');
    const fields = new Set([...reg.matchAll(/\bb\.([a-zA-Z]+)/g)].map((m) => m[1]));
    assert.deepEqual([...fields].sort(), ['acceptTerms', 'confirmAge', 'confirmResponsibility', 'password', 'termsVersion', 'username', 'website']);
    const table = /create table public\.profiles \(([\s\S]*?)\n\);/.exec(read('supabase/migrations/0001_profiles_and_helpers.sql'))?.[1] ?? '';
    const profileCols = [...table.matchAll(/^\s{2}([a-z_]+) (?:uuid|text|boolean|timestamptz)/gm)].map((m) => m[1]);
    assert.ok(profileCols.includes('username') && profileCols.length >= 10, String(profileCols));
    for (const c of profileCols) assert.ok(!/email|phone|cpf|address|birth|name$/.test(c) || c === 'username', `coluna pessoal: ${c}`);
  });

  it('versão dos três textos = versão exigida no cadastro', () => {
    for (const doc of ['termos-uso', 'politica-privacidade', 'avisos']) {
      assert.match(read(`docs/legal/${doc}.md`), new RegExp(`\\*\\*Versão:\\*\\* ${CURRENT_TERMS_VERSION.replace('.', '\\.')} `), doc);
    }
  });
});

describe('LEGAL-2 · números e prazos prometidos = números do código', () => {
  it(`senha mínima: ${USER_MIN_PASSWORD} (usuário) e ${ADMIN_MIN_PASSWORD} (admin)`, () => {
    assert.match(termos, new RegExp(`mínimo de ${USER_MIN_PASSWORD} caracteres`));
    assert.match(politica, new RegExp(`mínimo de ${USER_MIN_PASSWORD} caracteres; ${ADMIN_MIN_PASSWORD} para o administrador`));
  });

  it('bloqueio após 5 tentativas erradas por 15 minutos (pelo app, sem prometer que é absoluto — QA-01)', () => {
    assert.match(politica, /no aplicativo, depois de 5 tentativas erradas o login daquela conta fica bloqueado por 15 minutos/);
    assert.match(politica, /dificulta, mas não impede por completo/);
    assert.doesNotMatch(politica, /bloqueio após 5 tentativas/);
    assert.match(sql, /login_attempt_bump\('username', [^;]*, 5\)/);
    assert.match(sql, /locked_until := now\(\) \+ interval '15 minutes'/);
  });

  it('registros de segurança apagados em 6 meses', () => {
    assert.match(politica, /Por quanto tempo: 6 meses, depois são apagados automaticamente/);
    assert.match(sql, /delete from public\.audit_log where created_at < now\(\) - interval '6 months'/);
  });

  it('mensagens ao administrador apagadas 6 meses após a última atividade (envio ou resposta)', () => {
    assert.match(politica, /Mensagens ao administrador \| 6 meses após a última atividade/);
    assert.doesNotMatch(politica, /Enquanto forem necessárias para o atendimento/);
    const retention = read('supabase/migrations/0009_message_retention.sql');
    assert.match(retention, /delete from public\.admin_messages m\s+where greatest\(m\.created_at, coalesce\(m\.replied_at, m\.created_at\)\) <= now\(\) - interval '6 months'/);
    assert.match(retention, /cron\.schedule\('equilibrio_purge_old_messages'/);
  });

  it('lixeira das listas: itens, sublistas e listas apagados de vez 30 dias depois (Parte 2)', () => {
    assert.match(politica, /Itens, sublistas e listas na lixeira \| Apagados de vez 30 dias depois/);
    const trash = read('supabase/migrations/0012_list_trash_and_export.sql');
    for (const t of ['list_items', 'list_sections', 'shopping_lists']) {
      assert.match(trash, new RegExp(`delete from public\\.${t} where deleted_at < now\\(\\) - interval '30 days'`), t);
    }
    assert.match(trash, /cron\.schedule\('equilibrio_purge_list_trash'/);
  });

  it('histórico de compras: enquanto a conta existir; o usuário apaga cada compra (Parte 2)', () => {
    assert.match(politica, /Histórico de compras \| Enquanto a conta existir\. Você pode apagar cada compra\./);
    const trash = read('supabase/migrations/0012_list_trash_and_export.sql');
    const job = /create function public\.job_purge_list_trash[\s\S]*?\$\$;/.exec(trash)?.[0] ?? '';
    assert.ok(job && !/purchases/.test(job), 'a rotina da lixeira não pode apagar o histórico');
    const rpc = read('supabase/migrations/0011_apply_list_ops.sql');
    assert.match(rpc, /when 'purchase\.delete' then[\s\S]*?delete from public\.purchases p where p\.id = v_id;/);
    // owner_id -> profiles on delete cascade: excluir a conta apaga o histórico.
    const tables = read('supabase/migrations/0010_shopping_lists.sql');
    const purchases = /create table public\.purchases \(([\s\S]*?)\n\);/.exec(tables)?.[1] ?? '';
    assert.match(purchases, /owner_id uuid not null references public\.profiles \(id\) on delete cascade/);
  });

  it('contas sem uso por 3 meses desativadas, sem apagar dados', () => {
    assert.match(termos, /Contas sem uso por 3 meses são desativadas automaticamente\. Seus dados não são apagados/);
    assert.match(sql, /coalesce\(p\.last_seen_at, p\.created_at\) < now\(\) - interval '3 months'/);
    const job = /create function public\.job_disable_inactive[\s\S]*?\$\$;/.exec(sql)?.[0] ?? '';
    assert.ok(!/delete from public\.(profiles|admin_messages)/.test(job), 'a rotina de inatividade não pode apagar dados');
  });

  it(`mensagem ao administrador: até ${MESSAGE_MAX} caracteres`, () => {
    assert.match(politica, new RegExp(`até ${MESSAGE_MAX.toLocaleString('pt-BR')} caracteres`));
  });
});

describe('LEGAL-3 · eventos de segurança declarados = eventos gravados', () => {
  // Cada evento do CHECK de audit_log precisa estar descrito na Política (item 2.5).
  const PHRASE = {
    login_ok: 'login certo ou errado',
    login_fail: 'login certo ou errado',
    lockout: 'bloqueio por tentativas',
    register: 'cadastro',
    activate: 'ativação',
    deactivate: 'desativação',
    temp_password: 'senha provisória',
    password_change: 'troca de senha',
    data_export: 'download de dados',
    account_delete: 'exclusão de conta',
    inactivity_disable: 'desativação por inatividade',
  };
  const events = [.../constraint audit_log_event_check check \(event in \(([\s\S]*?)\)\)/.exec(auditSql)?.[1].matchAll(/'([a-z_]+)'/g) ?? []].map((m) => m[1]);
  const section = /### 2\.5 Registros de segurança([\s\S]*?)### 2\.6/.exec(flat(visible(read('docs/legal/politica-privacidade.md'))).replace(/ (#+ )/g, '\n$1'))?.[1] ?? politica;

  it('há eventos no banco e a seção 2.5 da Política foi encontrada', () => {
    assert.ok(events.length >= 11, String(events));
    assert.ok(section !== politica && section.length < 2000, 'seção 2.5 não isolada');
  });
  for (const ev of events) {
    it(`evento "${ev}" está na Política`, () => {
      const phrase = PHRASE[/** @type {keyof typeof PHRASE} */ (ev)];
      assert.ok(phrase, `evento novo sem descrição na Política: ${ev}`);
      assert.ok(section.includes(phrase), `Política 2.5 não menciona "${phrase}"`);
    });
  }

  it('IP nunca é gravado em claro pelo app (audit_log/admin_messages só têm ip_hash)', () => {
    const all = read('supabase/migrations/0002_audit_log.sql') + read('supabase/migrations/0004_admin_messages.sql');
    assert.ok(!/^\s+ip\s+(inet|text)/m.test(all));
    assert.match(all, /ip_hash text/);
  });
});

describe('LEGAL-4 · avisos obrigatórios do cadastro', () => {
  it('aviso 18+ e as três declarações existem; o cadastro exige as três', () => {
    assert.match(avisos, /somente para maiores de 18 anos/);
    for (const t of ['Tenho 18 anos ou mais.', 'uso o sistema sob minha inteira responsabilidade', 'Li e aceito os [Termos de Uso]']) {
      assert.ok(avisos.includes(t), t);
    }
    const reg = read('supabase/functions/_shared/handlers/register.js');
    assert.match(reg, /b\.confirmAge !== true \|\| b\.confirmResponsibility !== true \|\| b\.acceptTerms !== true/);
  });
});

// QA-08 (bloqueia a PUBLICAÇÃO, não o desenvolvimento): marcadores do dono ainda
// visíveis ao usuário nos textos legais.
finding('QA-08', 'LEGAL · nenhum marcador [A PREENCHER] visível nos textos legais', () => {
  const pending = [];
  for (const doc of ['termos-uso', 'politica-privacidade', 'avisos']) {
    for (const m of visible(read(`docs/legal/${doc}.md`)).matchAll(/\[([A-ZÇÃÕÉÊÍÓÚ ]{4,})\]/g)) pending.push(`${doc}: [${m[1]}]`);
  }
  assert.deepEqual([...new Set(pending)], []);
});
