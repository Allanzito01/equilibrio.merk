import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { TextArea } from '../../components/TextArea';
import { api } from '../../lib/api';
import type { AdminMessage } from '../../lib/api-types';
import { friendlyError } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import { useApiCall } from '../../lib/use-api';
import { useApiQuery } from '../../lib/use-api-query';

const REPLY_MAX = 2000;

function senderLabel(m: AdminMessage): string {
  if (m.senderUsername) return `Usuário: ${m.senderUsername}`;
  if (m.nickname) return `Visitante: ${m.nickname}`;
  return 'Visitante anônimo';
}

function ReplyForm({ message, onDone }: { message: AdminMessage; onDone: () => void }) {
  const call = useApiCall();
  const [reply, setReply] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!reply.trim()) {
      setError('Escreva a resposta.');
      return;
    }
    setBusy(true);
    const result = await call(() => api.admin.replyMessage(message.id, reply.trim()));
    setBusy(false);
    if (!result.ok) {
      setError(friendlyError(result.error));
      return;
    }
    setReply('');
    setError(null);
    onDone();
  };
  return (
    <form className="stack-sm" onSubmit={onSubmit} noValidate aria-label={`Responder: ${senderLabel(message)}`}>
      <TextArea
        label="Sua resposta"
        name="reply"
        maxLength={REPLY_MAX}
        showCount
        value={reply}
        onChange={(e) => setReply(e.target.value)}
        error={error}
        rows={3}
      />
      <Button type="submit" block loading={busy}>
        Enviar resposta
      </Button>
    </form>
  );
}

export function MessagesTab({ onCount }: { onCount: (open: number) => void }) {
  const request = useCallback(() => api.admin.messages(), []);
  const { data: messages, error, reload } = useApiQuery<AdminMessage[]>(request);

  useEffect(() => {
    if (messages) onCount(messages.filter((m) => !m.reply).length);
  }, [messages, onCount]);

  return (
    <div className="stack">
      {error && (
        <Alert variant="error">
          <p>{error}</p>
        </Alert>
      )}
      {messages === null && !error && <p className="muted">Carregando mensagens…</p>}
      {messages?.length === 0 && <p className="muted">Nenhuma mensagem.</p>}
      <ul className="plain-list stack-sm" aria-label="Mensagens recebidas">
        {messages?.map((m) => (
          <li key={m.id} className="card stack-sm">
            <div className="row row--between">
              <strong>{senderLabel(m)}</strong>
              {m.reply ? <Badge variant="success">Respondida</Badge> : <Badge variant="warning">Nova</Badge>}
            </div>
            <p className="meta">{formatDateTime(m.createdAt)}</p>
            <p className="message-text">{m.message}</p>
            {m.reply ? (
              <div className="reply">
                <strong>Sua resposta{m.repliedAt ? ` · ${formatDateTime(m.repliedAt)}` : ''}</strong>
                <p>{m.reply}</p>
              </div>
            ) : m.senderUsername ? (
              <ReplyForm message={m} onDone={reload} />
            ) : (
              <>
                <p className="meta">Mensagem anônima: a pessoa não tem como ver uma resposta pelo aplicativo.</p>
                <ReplyForm message={m} onDone={reload} />
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
