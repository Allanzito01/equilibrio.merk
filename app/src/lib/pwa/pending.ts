/*
 * Quem tem alterações na fila offline (a loja do dono e a de quem abriu um link) se
 * registra aqui enquanto está ligado. Assim o aviso de "Nova versão", que fica fora das
 * telas, consegue esperar o envio antes de recarregar. A fila continua no localStorage:
 * recarregar nunca a apaga.
 */

export interface PendingSender {
  /** Alterações ainda não enviadas. */
  readonly pendingCount: number;
  /** Tenta enviar já, com prazo; devolve quantas sobraram. */
  sendPendingNow(timeoutMs: number): Promise<number>;
}

const senders = new Set<PendingSender>();

/** Registra a loja; devolve a função que a tira do registro. */
export function registerPendingSender(sender: PendingSender): () => void {
  senders.add(sender);
  return () => {
    senders.delete(sender);
  };
}

export function pendingChanges(): number {
  let total = 0;
  for (const sender of senders) total += sender.pendingCount;
  return total;
}

/** Envia a fila de todas as lojas ligadas, com prazo. Devolve quantas alterações sobraram. */
export async function sendAllPending(timeoutMs: number): Promise<number> {
  const results = await Promise.all(
    [...senders].map((sender) => (sender.pendingCount > 0 ? sender.sendPendingNow(timeoutMs).catch(() => sender.pendingCount) : Promise.resolve(0))),
  );
  return results.reduce((sum, n) => sum + n, 0);
}
