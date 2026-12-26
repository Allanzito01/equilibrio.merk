import { useState, type FormEvent } from 'react';
import { Alert } from '../components/Alert';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Field } from '../components/Field';
import { Header } from '../components/Header';
import { SignOutButton } from '../components/lists/SignOutButton';
import { PageLayout } from '../components/PageLayout';
import { UpdateTools } from '../components/UpdateTools';
import { PATHS } from '../lib/access';
import { api } from '../lib/api';
import { useAuth, useProfile } from '../lib/auth-context';
import { downloadJson, exportFilename } from '../lib/download';
import { friendlyError } from '../lib/errors';
import { Link } from '../lib/router';
import { useApiCall } from '../lib/use-api';
import { AppearanceSection } from '../components/ThemePicker';

export const DELETED_NOTICE = 'Sua conta foi excluída e os seus dados foram apagados.';

function ExportSection() {
  const call = useApiCall();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const onExport = async () => {
    setBusy(true);
    setStatus(null);
    const result = await call(() => api.account.exportMyData());
    setBusy(false);
    if (!result.ok) {
      setStatus({ ok: false, text: friendlyError(result.error) });
      return;
    }
    downloadJson(result.data, exportFilename());
    setStatus({ ok: true, text: 'Arquivo baixado. Ele fica só no seu aparelho.' });
  };
  return (
    <section className="card stack-sm" aria-labelledby="sec-dados">
      <h2 className="card__title" id="sec-dados">
        Seus dados
      </h2>
      <p>Baixe uma cópia de tudo o que o sistema guarda sobre você, num arquivo (formato JSON).</p>
      <Button variant="secondary" block loading={busy} onClick={onExport}>
        Baixar meus dados
      </Button>
      {status && (
        <Alert variant={status.ok ? 'success' : 'error'}>
          <p>{status.text}</p>
        </Alert>
      )}
    </section>
  );
}

function DeleteSection() {
  const { signOut } = useAuth();
  const call = useApiCall();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onDelete = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) {
      setError('Digite a sua senha para confirmar.');
      return;
    }
    if (!understood) {
      setError('Marque a caixa confirmando que entendeu.');
      return;
    }
    setError(null);
    setBusy(true);
    const result = await call(() => api.account.deleteAccount(password));
    setBusy(false);
    if (!result.ok) {
      setPassword('');
      setError(result.error.code === 'invalid_credentials' ? 'A senha não confere.' : friendlyError(result.error));
      return;
    }
    await signOut(DELETED_NOTICE);
  };

  return (
    <section className="card card--danger stack-sm" aria-labelledby="sec-excluir">
      <h2 className="card__title" id="sec-excluir">
        Excluir conta
      </h2>
      <p>Apaga a sua conta e todos os seus dados. <strong>Não dá para desfazer.</strong></p>
      {!open ? (
        <Button variant="secondary" block onClick={() => setOpen(true)}>
          Quero excluir minha conta
        </Button>
      ) : (
        <form className="stack-sm" onSubmit={onDelete} noValidate aria-label="Confirmar exclusão da conta">
          <Field
            label="Sua senha"
            name="password"
            type="password"
            autoComplete="current-password"
            revealable
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Checkbox
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
            label="Entendo que a exclusão apaga tudo e não pode ser desfeita."
          />
          {error && (
            <Alert variant="error">
              <p>{error}</p>
            </Alert>
          )}
          <Button type="submit" variant="danger" block loading={busy}>
            Excluir minha conta para sempre
          </Button>
          <Button variant="ghost" block onClick={() => setOpen(false)}>
            Cancelar
          </Button>
        </form>
      )}
    </section>
  );
}

export function AccountPage() {
  const profile = useProfile();
  return (
    <PageLayout header={<Header title="Minha conta" backTo={PATHS.home} />}>
      <div className="stack">
        <section className="card stack-sm" aria-labelledby="sec-usuario">
          <h2 className="card__title" id="sec-usuario">
            Seu usuário
          </h2>
          <div className="row">
            <span className="page-title">{profile.username}</span>
            {profile.role === 'admin' && <Badge variant="info">Administrador</Badge>}
          </div>
        </section>

        <section className="card stack-sm" aria-labelledby="sec-senha">
          <h2 className="card__title" id="sec-senha">
            Senha
          </h2>
          <p>Ao trocar a senha, os outros aparelhos conectados saem da conta.</p>
          <Link className="btn btn--secondary btn--block" to={PATHS.changePassword}>
            Trocar senha
          </Link>
        </section>

        <AppearanceSection />

        <ExportSection />

        <UpdateTools variant="card" />

        {profile.role === 'admin' ? (
          <Alert variant="info" title="Conta de administrador" live="off">
            <p>A conta de administrador não pode ser excluída pelo aplicativo — só pelo script de administração.</p>
          </Alert>
        ) : (
          <DeleteSection />
        )}

        <SignOutButton label="Sair da conta" />
      </div>
    </PageLayout>
  );
}
