/*
 * D3: a escolha "Usar a voz" fica no aparelho, por conta (user id) ou por sessão de quem recebeu
 * o link (`shopper:<id local>`). Só guarda "1" — nunca texto falado (D7).
 */
const PREFIX = 'equilibrio-merk-voz:';

export function voiceConsentKey(owner: string): string {
  return `${PREFIX}${owner}`;
}

export function hasVoiceConsent(owner: string): boolean {
  try {
    return localStorage.getItem(voiceConsentKey(owner)) === '1';
  } catch {
    return false;
  }
}

export function saveVoiceConsent(owner: string): void {
  try {
    localStorage.setItem(voiceConsentKey(owner), '1');
  } catch {
    /* armazenamento indisponível: o aviso aparece de novo da próxima vez */
  }
}
