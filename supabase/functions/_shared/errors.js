// @ts-check
// Códigos e mensagens do contrato das Edge Functions (nota "Contrato técnico").
// Mensagens em pt-BR, seguras para exibir: nunca incluem detalhe interno.

/** @typedef {'invalid_input'|'invalid_credentials'|'locked'|'pending_approval'|'account_disabled'|'rate_limited'|'forbidden'|'weak_password'|'username_taken'|'must_change_password'|'internal'} ErrorCode */

/** @type {Record<ErrorCode, { status: number, message: string }>} */
export const ERRORS = {
  invalid_input: { status: 400, message: 'Dados inválidos. Confira os campos e tente de novo.' },
  invalid_credentials: { status: 401, message: 'Usuário ou senha incorretos.' },
  locked: { status: 429, message: 'Muitas tentativas erradas. Aguarde 15 minutos e tente de novo.' },
  pending_approval: { status: 403, message: 'Cadastro aguardando aprovação do administrador.' },
  account_disabled: { status: 403, message: 'Conta desativada. Fale com o administrador.' },
  rate_limited: { status: 429, message: 'Muitas solicitações. Tente de novo mais tarde.' },
  forbidden: { status: 403, message: 'Você não tem permissão para fazer isso.' },
  weak_password: { status: 400, message: 'Senha fraca. Use pelo menos 10 caracteres e evite senhas comuns.' },
  username_taken: { status: 409, message: 'Esse nome de usuário já está em uso. Escolha outro.' },
  must_change_password: { status: 403, message: 'Troque sua senha provisória antes de continuar.' },
  internal: { status: 500, message: 'Algo deu errado. Tente de novo em instantes.' },
};

export const ERROR_CODES = /** @type {ErrorCode[]} */ (Object.keys(ERRORS));

export class ApiError extends Error {
  /** @param {ErrorCode} code @param {string} [message] mensagem segura (pt-BR) */
  constructor(code, message) {
    super(message ?? ERRORS[code].message);
    this.code = code;
    this.status = ERRORS[code].status;
  }
}

/** @param {ErrorCode} code @param {string} [message] */
export const fail = (code, message) => {
  throw new ApiError(code, message);
};
