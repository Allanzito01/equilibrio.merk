// @ts-check
// Node 18 não expõe WebCrypto em globalThis.crypto (Deno e Node ≥ 19 expõem).
// Só os testes precisam disto; o código das funções usa globalThis.crypto.
import { webcrypto } from 'node:crypto';

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
}
