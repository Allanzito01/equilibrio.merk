import { useCallback, useState, type FormEvent } from 'react';
import { Alert } from '../components/Alert';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { Field } from '../components/Field';
import { Header } from '../components/Header';
import { PageLayout } from '../components/PageLayout';
import { TextArea } from '../components/TextArea';
import { PATHS } from '../lib/access';
import { api } from '../lib/api';
import type { MyMessage } from '../lib/api-types';
import { useAuth } from '../lib/auth-context';
import { friendlyError } from '../lib/errors';
import { useApiQuery } from '../lib/use-api-query';
import { formatDateTime } from '../lib/format';
import { Link } from '../lib/router';

export const MESSAGE_MAX = 2000;
const NICKNAME_MAX = 40;

/** Recarrega ao ser montado de novo (o formulário troca a "key" depois de cada envio). */
function MyMessages() {
  const request = useCallback(() => api.contact.myMessages(), []);
  const { data: messages, error } = useApiQuery<MyMessage[]>(request);

  return (
    <section className="stack-sm" aria-labelledby="minhas-mensagens">
      <h2 className="card__title" id="minhas-mensagens">
        Minhas mensagens
      </h2>
      {error && (
        <Alert variant="error">
          <p>{error}</p>
        </Alert>
      )}
      {messages === null && !error && <p className="muted">Carregando…</p>}
      {messages?.length === 0 && <p className="muted">Você ainda não enviou mensagens.</p>}
      <ul className="plain-list stack-sm">
        {messages?.map((m) => (
          <li key={m.id} className="card">
            <div className="row row--between">
              <span className="meta">{formatDateTime(m.createdAt)}</span>
              {m.reply ? <Badge variant="success">Respondida</Badge> : <Badge variant="neutral">Aguardando resposta</Badge>}
            </div>
            <p className="message-text">{m.message}</p>
            {m.reply && (
              <div className="reply">
                <strong>Resposta do administrador</strong>
                <p>{m.reply}</p>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function ContactPage() {
  const { state } = useAuth();
  const signedIn = state.status === 'signed_in';
  const [nickname, setNickname] = useState('');
  const [message, setMessage] = useState('');
  const [website, setWebsite] = useState(''); // honeypot
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setSent(false);
    const text = message.trim();
    if (!text) {
      setError('Escreva a sua mensagem.');
      return;
    }
    setError(null);
    setBusy(true);
    const result = await api.contact.send({
      ...(signedIn || !nickname.trim() ? {} : { nickname: nickname.trim() }),
      message: text,
      website: website as '',
    });
    setBusy(false);
    if (!result.ok) {
      setError(friendlyError(result.error));
      return;
    }
    setMessage('');
    setSent(true);
    setReloadKey((k) => k + 1);
  };

  return (
    <PageLayout header={<Header title="Fale com o administrador" backTo={signedIn ? PATHS.home : PATHS.login} />}>
      <div className="stack">
        <form className="stack" onSubmit={onSubmit} noValidate aria-label="Enviar mensagem ao administrador">
          {!signedIn && (
            <Alert variant="info" live="off">
              <p>
                Você pode escrever sem entrar na conta. Mas a resposta só aparece aqui para quem está logado —{' '}
                <Link to={PATHS.login}>entre primeiro</Link> se quiser acompanhar.
              </p>
            </Alert>
          )}
          {!signedIn && (
            <Field
              label="Apelido (opcional)"
              hint="Não use seu nome completo."
              name="nickname"
              autoComplete="off"
              maxLength={NICKNAME_MAX}
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
            />
          )}
          <TextArea
            label="Mensagem"
            hint="Não envie senhas nem dados pessoais."
            name="message"
            maxLength={MESSAGE_MAX}
            showCount
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            error={error}
            required
          />
          <div className="hp" aria-hidden="true">
            <label>
              Não preencha este campo
              <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
          </div>
          {sent && (
            <Alert variant="success" title="Mensagem enviada">
              <p>O administrador vai ler a sua mensagem.{signedIn ? ' A resposta aparece logo abaixo.' : ''}</p>
            </Alert>
          )}
          <Button type="submit" block loading={busy}>
            Enviar mensagem
          </Button>
        </form>
        {signedIn && <MyMessages key={reloadKey} />}
      </div>
    </PageLayout>
  );
}
