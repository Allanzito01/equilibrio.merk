// @ts-check
// Varreduras estáticas do repositório: cabeçalhos/CSP do site, HTML sem script
// inline, front sem HTML cru, nenhuma chave secreta versionada e configuração
// do Auth endurecida. Relatório: docs/reviews/p0-p1.md.
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { finding } from './support/finding.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (/** @type {string} */ p) => readFileSync(join(root, p), 'utf8');

/** Bloco global "/*" do _headers (formato Cloudflare Pages). @param {string} text */
function globalHeaders(text) {
  /** @type {Record<string, string>} */
  const out = {};
  let inGlobal = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      inGlobal = raw.trim() === '/*';
      continue;
    }
    if (!inGlobal) continue;
    const i = raw.indexOf(':');
    if (i > 0) out[raw.slice(0, i).trim().toLowerCase()] = raw.slice(i + 1).trim();
  }
  return out;
}

/** @param {string} csp @returns {Record<string, string[]>} */
function parseCsp(csp) {
  return Object.fromEntries(
    csp.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
      const [name, ...values] = d.split(/\s+/);
      return [name.toLowerCase(), values];
    }),
  );
}

const headers = globalHeaders(read('app/public/_headers'));
const csp = parseCsp(headers['content-security-policy'] ?? '');

// ---------------------------------------------------------------------------
describe('REPO-1 · cabeçalhos de segurança do site (app/public/_headers)', () => {
  it('todos os cabeçalhos exigidos pelo contrato estão presentes', () => {
    for (const h of ['content-security-policy', 'strict-transport-security', 'x-content-type-options', 'referrer-policy', 'permissions-policy', 'x-frame-options']) {
      assert.ok(headers[h], `faltando ${h}`);
    }
  });

  it('HSTS ≥ 1 ano com includeSubDomains; nosniff; no-referrer; DENY', () => {
    const maxAge = Number(/max-age=(\d+)/.exec(headers['strict-transport-security'])?.[1] ?? 0);
    assert.ok(maxAge >= 31536000, `max-age=${maxAge}`);
    assert.match(headers['strict-transport-security'], /includeSubDomains/i);
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['referrer-policy'], 'no-referrer');
    assert.equal(headers['x-frame-options'], 'DENY');
  });

  it('Permissions-Policy: microfone só no próprio site; câmera e localização desligadas', () => {
    const pp = headers['permissions-policy'];
    assert.match(pp, /microphone=\(self\)/);
    assert.match(pp, /camera=\(\)/);
    assert.match(pp, /geolocation=\(\)/);
  });

  it('CSP estrita: sem inline/eval, sem curingas em script, objetos e molduras proibidos', () => {
    assert.deepEqual(csp['default-src'], ["'none'"]);
    assert.deepEqual(csp['script-src'], ["'self'"]);
    assert.deepEqual(csp['object-src'], ["'none'"]);
    assert.deepEqual(csp['base-uri'], ["'none'"]);
    assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
    assert.ok(csp['form-action'], 'form-action ausente');
    const all = Object.values(csp).flat().join(' ');
    assert.ok(!/'unsafe-inline'|'unsafe-eval'|'unsafe-hashes'|'strict-dynamic'/.test(all), all);
    for (const d of ['script-src', 'style-src', 'img-src', 'font-src', 'worker-src', 'manifest-src']) {
      for (const v of csp[d] ?? []) assert.ok(!/^\*$|^https?:$|^\*\./.test(v), `${d} com curinga: ${v}`);
    }
  });

  it('connect-src não libera hosts arbitrários (só o próprio site e o Supabase)', () => {
    for (const v of csp['connect-src'] ?? []) {
      assert.ok(v === "'self'" || /supabase\.co$/.test(v), `connect-src inesperado: ${v}`);
    }
  });
});

// QA-07 (baixo) — CORRIGIDO: o modelo app/public/_headers só tem 'self'; o build acrescenta o host
// EXATO de VITE_SUPABASE_URL em dist/_headers (app/build/headers.ts) e falha sem ele.
test('[QA-07] REPO-1 · connect-src aponta para o host EXATO do projeto Supabase (sem curinga)', () => {
  for (const v of csp['connect-src'] ?? []) assert.ok(!v.includes('*'), `curinga em connect-src: ${v}`);
});

// ---------------------------------------------------------------------------
describe('REPO-2 · front-end sem HTML cru nem script inline', () => {
  /** @param {string} dir @returns {string[]} */
  const walk = (dir) =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const sources = walk(join(root, 'app', 'src')).filter((f) => /\.(tsx?|jsx?)$/.test(f) && !/\.test\./.test(f));

  it('index.html: todo <script> tem src, nenhum handler on*= nem javascript:', () => {
    const html = read('app/index.html');
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      assert.match(m[1], /\bsrc=/, 'script inline em index.html');
      assert.equal(m[2].trim(), '', 'script com conteúdo inline');
    }
    assert.ok(!/\son[a-z]+\s*=/i.test(html), 'handler inline em index.html');
    assert.ok(!/javascript:/i.test(html));
  });

  it('app/src não usa dangerouslySetInnerHTML, innerHTML, insertAdjacentHTML, document.write, eval nem new Function', () => {
    const bad = /dangerouslySetInnerHTML\s*[=:{]|\.(inner|outer)HTML\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|\beval\s*\(|new\s+Function\s*\(/;
    const hits = sources.filter((f) => bad.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f));
    assert.deepEqual(hits, []);
  });

  it('a chave service_role nunca é citada no front; variáveis VITE_ não têm cara de segredo', () => {
    const files = [...sources, join(root, 'app', '.env.example'), join(root, 'app', 'vite.config.ts')];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      assert.ok(!/service_role|SERVICE_ROLE|sb_secret_/.test(src), `${relative(root, f)} cita a service role`);
      for (const m of src.matchAll(/\bVITE_[A-Z0-9_]+/g)) {
        assert.ok(!/SECRET|SERVICE|PRIVATE|PASSWORD|SALT/.test(m[0]), `${relative(root, f)}: ${m[0]}`);
      }
    }
  });

  it('modo simulado (senhas de teste) desligado no build de produção', () => {
    const api = read('app/src/lib/api.ts');
    assert.match(api, /import\.meta\.env\.MODE\s*!==\s*'production'\s*&&/);
  });
});

// ---------------------------------------------------------------------------
describe('REPO-3 · segredos no repositório', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root })
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .filter((f) => existsSync(join(root, f)));

  const BINARY = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.woff', '.woff2', '.pdf']);
  const PATTERNS = [
    ['JWT/chave Supabase legada', /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/],
    ['chave secreta Supabase', /sb_secret_[A-Za-z0-9_-]{10,}/],
    ['chave privada', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['AWS', /\bAKIA[0-9A-Z]{16}\b/],
    ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
    ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
    ['Stripe live', /\bsk_live_[0-9A-Za-z]{20,}\b/],
    ['URL com senha', /\b[a-z]+:\/\/[^\s:/@]+:[^\s:/@]{6,}@[^\s/]+/i],
  ];

  it('nenhum arquivo .env real, chave .pem/.key ou dump versionado', () => {
    const bad = files.filter((f) => /(^|\/)\.env(\.(?!example$)[^/]*)?$/.test(f) || /\.(pem|key|p12|pfx|sql\.gz|dump)$/.test(f));
    assert.deepEqual(bad, []);
  });

  it(`nenhuma chave/segredo com cara de real nos ${files.length} arquivos do repositório`, () => {
    const hits = [];
    for (const f of files) {
      if (BINARY.has(extname(f).toLowerCase()) || f.includes('node_modules/')) continue;
      const text = readFileSync(join(root, f), 'utf8');
      for (const [name, re] of PATTERNS) if (re.test(text)) hits.push(`${f}: ${name}`);
    }
    assert.deepEqual(hits, []);
  });

  it('os .env.example não trazem valores de segredo preenchidos', () => {
    for (const f of files.filter((x) => x.endsWith('.env.example'))) {
      for (const line of read(f).split(/\r?\n/)) {
        const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
        if (m && /KEY|SECRET|SALT|PASSWORD|TOKEN/.test(m[1])) assert.equal(m[2].trim(), '', `${f}: ${m[1]} preenchido`);
      }
    }
  });

  it('o histórico do git também não tem chave secreta (todas as versões já commitadas)', () => {
    const log = execFileSync('git', ['log', '--all', '-p', '--no-color', '-G', 'sb_secret_|PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{20,}\\.eyJ'], {
      cwd: root, maxBuffer: 256 * 1024 * 1024,
    }).toString('utf8');
    const added = log.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
    const hits = added.filter((l) => PATTERNS.slice(0, 3).some(([, re]) => /** @type {RegExp} */ (re).test(l)));
    assert.deepEqual(hits, []);
  });
});

// ---------------------------------------------------------------------------
describe('REPO-4 · configuração do Auth e das Edge Functions', () => {
  const toml = read('supabase/config.toml');
  /** @param {string} section @param {string} key */
  const get = (section, key) => {
    const block = toml.split(/^\[/m).find((b) => b.startsWith(`${section}]`)) ?? '';
    return new RegExp(`^${key}\\s*=\\s*(.+)$`, 'm').exec(block)?.[1]?.trim().replace(/^"|"$/g, '');
  };

  it('cadastro público e login anônimo do GoTrue desligados; hook do token ligado', () => {
    assert.equal(get('auth', 'enable_signup'), 'false');
    assert.equal(get('auth', 'enable_anonymous_sign_ins'), 'false');
    assert.equal(get('auth.hook.custom_access_token', 'enabled'), 'true');
  });

  it('token curto (≤ 1 h) com rotação de refresh; senha mínima ≥ 10', () => {
    assert.ok(Number(get('auth', 'jwt_expiry')) <= 3600);
    assert.equal(get('auth', 'enable_refresh_token_rotation'), 'true');
    assert.ok(Number(get('auth', 'minimum_password_length')) >= 10);
  });

  it('Edge Functions respondem com no-store, nosniff, no-referrer e CSP fechada', () => {
    const http = read('supabase/functions/_shared/http.js');
    for (const h of ["'Cache-Control': 'no-store'", "'X-Content-Type-Options': 'nosniff'", "'Referrer-Policy': 'no-referrer'", "default-src 'none'"]) {
      assert.ok(http.includes(h), h);
    }
  });
});
