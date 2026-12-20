import type { ApiError, ApiErrorCode } from './api-types';

/*
 * Textos simples (pt-BR) para cada código de erro do contrato.
 * Para alguns códigos o servidor manda uma explicação mais específica (ex.: "A nova senha
 * precisa ser diferente da atual.") — essa é segura para exibir e tem preferência.
 */

export const ERROR_TEXT: Record<ApiErrorCode, string> = {
  invalid_input: 'Alguns dados não estão certos. Confira os campos e tente de novo.',
  invalid_credentials: 'Usuário ou senha incorretos.',
  locked: 'Muitas tentativas erradas. Por segurança, espere 15 minutos e tente de novo.',
  pending_approval: 'Seu cadastro ainda está aguardando a aprovação do administrador.',
  account_disabled: 'Sua conta está desativada. Fale com o administrador.',
  rate_limited: 'Muitas tentativas em pouco tempo. Espere um pouco e tente de novo.',
  forbidden: 'Você não tem permissão para fazer isso.',
  weak_password: 'Senha fraca. Use pelo menos 10 caracteres e evite senhas comuns, como "1234567890".',
  username_taken: 'Esse nome de usuário já está em uso. Escolha outro.',
  must_change_password: 'Antes de continuar, troque a sua senha provisória.',
  not_found: 'Isso não existe mais (pode ter sido apagado).',
  limit_reached: 'Você chegou ao limite permitido.',
  nothing_checked: 'Marque pelo menos 1 item antes de finalizar a compra.',
  batch_too_large: 'Alterações demais de uma vez. Tente de novo em partes.',
  share_full: 'Este link já foi aberto em muitos aparelhos.',
  share_expired: 'Este link não vale mais.',
  internal: 'Algo deu errado do nosso lado. Tente de novo em instantes.',
};

/** Códigos em que a mensagem do servidor costuma ser mais específica que o texto padrão. */
const PREFER_SERVER_MESSAGE: ReadonlySet<ApiErrorCode> = new Set([
  'invalid_input',
  'weak_password',
  'forbidden',
  'rate_limited',
  'limit_reached',
  'not_found',
]);

const MAX_SERVER_MESSAGE = 240;

export function friendlyError(error: ApiError): string {
  const fallback = ERROR_TEXT[error.code] ?? ERROR_TEXT.internal;
  const server = typeof error.message === 'string' ? error.message.trim() : '';
  if (PREFER_SERVER_MESSAGE.has(error.code) && server && server.length <= MAX_SERVER_MESSAGE) return server;
  return fallback;
}
