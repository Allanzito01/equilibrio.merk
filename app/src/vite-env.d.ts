/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

/** Versão do sistema, injetada no build a partir do package.json da raiz. */
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  /** "true" liga as respostas simuladas da API (ignorado em build de produção). */
  readonly VITE_API_MOCK?: string;
  /** Chave PÚBLICA do Cloudflare Turnstile. Vazia = captcha desligado (padrão). */
  readonly VITE_CAPTCHA_SITE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
