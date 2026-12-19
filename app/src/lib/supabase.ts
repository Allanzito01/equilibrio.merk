import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/*
 * Cliente ÚNICO do Supabase no app. Só usa a chave pública (anon); a segurança dos dados
 * vem das regras RLS do banco. Nunca coloque a service role key no front-end.
 */

let client: SupabaseClient | null = null;

export interface SupabaseConfig {
  url: string;
  anonKey: string;
}

export function readSupabaseConfig(env: ImportMetaEnv = import.meta.env): SupabaseConfig | null {
  const url = env.VITE_SUPABASE_URL?.trim();
  const anonKey = env.VITE_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;
  if (!/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) return null;
  return { url: url.replace(/\/+$/, ''), anonKey };
}

export function isSupabaseConfigured(): boolean {
  return readSupabaseConfig() !== null;
}

/** Devolve o cliente (criado na primeira chamada). Lança erro claro se o .env não estiver configurado. */
export function getSupabase(): SupabaseClient {
  if (client) return client;
  const config = readSupabaseConfig();
  if (!config) {
    throw new Error('Supabase não configurado: defina VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no app/.env.');
  }
  client = createClient(config.url, config.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'equilibrio-merk-auth',
    },
  });
  return client;
}
