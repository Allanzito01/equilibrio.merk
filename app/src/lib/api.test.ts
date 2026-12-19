import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, isMockEnabled, NETWORK_ERROR, parseEnvelope, UNEXPECTED_ERROR } from './api';
import { MOCK_PASSWORD } from './api-mock';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('parseEnvelope', () => {
  it('aceita sucesso e erro no formato do contrato', () => {
    expect(parseEnvelope({ ok: true, data: { a: 1 } })).toEqual({ ok: true, data: { a: 1 } });
    expect(parseEnvelope({ ok: false, error: { code: 'locked', message: 'Bloqueado.' } })).toEqual({
      ok: false,
      error: { code: 'locked', message: 'Bloqueado.' },
    });
  });

  it('qualquer outro formato vira erro genérico (não vaza detalhes)', () => {
    expect(parseEnvelope('stack trace...')).toEqual({ ok: false, error: UNEXPECTED_ERROR });
    expect(parseEnvelope({ message: 'boom' })).toEqual({ ok: false, error: UNEXPECTED_ERROR });
  });
});

describe('modo simulado (VITE_API_MOCK)', () => {
  it('liga só com a flag', () => {
    vi.stubEnv('VITE_API_MOCK', 'false');
    expect(isMockEnabled()).toBe(false);
    vi.stubEnv('VITE_API_MOCK', 'true');
    expect(isMockEnabled()).toBe(true);
  });

  it('responde login conforme o contrato', async () => {
    vi.stubEnv('VITE_API_MOCK', 'true');
    const okLogin = await api.login({ username: 'ana', password: MOCK_PASSWORD });
    expect(okLogin.ok && okLogin.data.profile).toEqual({ username: 'ana', role: 'user', status: 'active', mustChangePassword: false });

    const bad = await api.login({ username: 'ana', password: 'errada-123456' });
    expect(bad).toEqual({ ok: false, error: { code: 'invalid_credentials', message: 'Usuário ou senha incorretos.' } });

    const pending = await api.login({ username: 'pendente', password: MOCK_PASSWORD });
    expect(!pending.ok && pending.error.code).toBe('pending_approval');
  });
});

describe('chamada real às Edge Functions', () => {
  function configure() {
    vi.stubEnv('VITE_API_MOCK', 'false');
    vi.stubEnv('VITE_SUPABASE_URL', 'https://exemplo.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-key-de-teste');
  }

  it('faz POST JSON para /functions/v1/<nome> com a chave pública', async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data: { status: 'pending' } })));
    vi.stubGlobal('fetch', fetchMock);

    const result = await api.contact.send({ message: 'Olá', website: '' });

    expect(result).toEqual({ ok: true, data: { status: 'pending' } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://exemplo.supabase.co/functions/v1/contact');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', apikey: 'anon-key-de-teste' });
    expect(JSON.parse(String(init.body))).toEqual({ message: 'Olá', website: '' });
  });

  it('falha de rede vira mensagem amigável', async () => {
    configure();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await api.admin.listUsers()).toEqual({ ok: false, error: NETWORK_ERROR });
  });

  it('resposta que não é JSON vira erro genérico', async () => {
    configure();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>502</html>', { status: 502 })));
    expect(await api.account.exportMyData()).toEqual({ ok: false, error: UNEXPECTED_ERROR });
  });
});
