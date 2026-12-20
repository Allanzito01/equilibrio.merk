// @ts-check
// Códigos e mensagens do contrato das Edge Functions (nota "Contrato técnico").
// Mensagens em pt-BR, seguras para exibir: nunca incluem detalhe interno.

/** @typedef {'invalid_input'|'invalid_credentials'|'locked'|'pending_approval'|'account_disabled'|'rate_limited'|'forbidden'|'weak_password'|'username_taken'|'must_change_password'|'not_found'|'limit_reached'|'share_expired'|'share_full'|'internal'} ErrorCode */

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
  // Parte 4 (função share): os códigos da apply_list_ops que o comprador pode receber,
  // mais os do link. (batch_too_large não chega ao comprador: um lote dele tem no
  // máximo 200 ops de 1 linha cada, abaixo do orçamento de 3000.) share_expired é a MESMA resposta para código inválido, cancelado
  // ou expirado (D10).
  not_found: { status: 404, message: 'Não encontrado.' },
  limit_reached: { status: 409, message: 'Limite atingido.' },
  share_expired: { status: 410, message: 'Este link não vale mais.' },
  share_full: { status: 409, message: 'Este link já foi aberto em muitos aparelhos.' },
  internal: { status: 500, message: 'Algo deu errado. Tente de novo em instantes.' },
};

export const ERROR_CODES = /** @type {ErrorCode[]} */ (Object.keys(ERRORS));

export class ApiError extends Error {
  /**
   * @param {ErrorCode} code @param {string} [message] mensagem segura (pt-BR)
   * @param {{ opIndex?: number|null }} [extra] opIndex: op que falhou num lote (função share)
   */
  constructor(code, message, extra) {
    super(message ?? ERRORS[code].message);
    this.code = code;
    this.status = ERRORS[code].status;
    /** @type {number|null|undefined} */
    this.opIndex = extra?.opIndex;
  }
}

/** @param {ErrorCode} code @param {string} [message] */
export const fail = (code, message) => {
  throw new ApiError(code, message);
};
