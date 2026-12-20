// @ts-check
// Referência JS de app_private.item_key (migration 0015, D9 do plano da Parte 3).
// O front (itemKey()) deve se comportar EXATAMENTE assim; os vetores comuns estão
// em tests/fixtures/item-key-vectors.json. Não usa toLowerCase()/normalize()/\s:
// eles dependem do locale/da versão do Unicode e o banco não faz igual.

/** Marcas combinantes (acento em NFD) e caracteres invisíveis (inclusive direção/formatação, 0016): removidos. */
const REMOVE = /[\u0300-\u036f\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** A–Z e a tabela de acentos do português (maiúsculas e minúsculas). */
const FROM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑáàâãäéèêëíìîïóòôõöúùûüçñ';
const TO = 'abcdefghijklmnopqrstuvwxyzaaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn';
/** Controles e espaços Unicode (lista fixa): viram UM espaço. */
const SPACES = /[\u0001-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
/** Tirados das pontas: espaço e pontuação (lista fixa). */
const TRIM = ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~«»“”‘’„‚‹›‐‑‒–—…¡¿·•';

/**
 * @param {string} name
 * @returns {string | null} a chave, ou null se não sobrar nada
 */
export function itemKey(name) {
  // O Postgres recusa \u0000 antes de chegar na função (texto e jsonb).
  if (name.includes('\u0000')) throw new Error('\\u0000 não é aceito');
  let s = name.replace(REMOVE, '');
  s = Array.from(s, (ch) => {
    const i = FROM.indexOf(ch);
    return i >= 0 ? TO[i] : ch;
  }).join('');
  s = s.replace(SPACES, ' ');
  const chars = Array.from(s);
  let a = 0;
  let b = chars.length;
  while (a < b && TRIM.includes(chars[a])) a++;
  while (b > a && TRIM.includes(chars[b - 1])) b--;
  s = chars.slice(a, b).join('');
  return s === '' ? null : s;
}
