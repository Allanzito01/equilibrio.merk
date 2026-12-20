import { useListsState, useListsStore } from '../../lib/lists/context';
import { Alert } from '../Alert';

/**
 * Situação do envio: "Sem internet — X alterações aguardando envio" e avisos de alterações
 * que o servidor recusou (descartadas da fila).
 */
export function SyncStatus() {
  const store = useListsStore();
  const { online, pending, notices, stuck } = useListsState();
  const plural = pending === 1 ? '1 alteração aguardando envio' : `${pending} alterações aguardando envio`;

  return (
    <>
      {!online && (
        <Alert variant="warning" title={pending ? `Sem internet — ${plural}` : 'Sem internet'}>
          <p>
            {pending
              ? 'Tudo fica salvo neste aparelho e é enviado sozinho quando a conexão voltar.'
              : 'Você pode continuar usando suas listas; as alterações serão enviadas quando a conexão voltar.'}
          </p>
        </Alert>
      )}
      {stuck && pending > 0 && (
        <Alert variant="warning" title="Envio atrasado">
          <p>
            {pending === 1
              ? 'Não foi possível enviar 1 alteração. Ela continua guardada neste aparelho.'
              : `Não foi possível enviar ${pending} alterações. Elas continuam guardadas neste aparelho.`}{' '}
            O envio é tentado de novo sozinho.
          </p>
        </Alert>
      )}
      {online && !stuck && pending > 0 && <p className="meta sync-status" role="status">Salvando {plural.replace(' aguardando envio', '')}…</p>}
      {notices.map((n) => (
        <div key={n.id} className="stack-sm">
          <Alert variant="error" title="Alteração não salva">
            <p>{n.text}</p>
          </Alert>
          <button type="button" className="btn btn--ghost btn--block" onClick={() => store.dismissNotice(n.id)}>
            Entendi
          </button>
        </div>
      ))}
    </>
  );
}
