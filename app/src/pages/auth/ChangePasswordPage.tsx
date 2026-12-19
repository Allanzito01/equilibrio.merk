import { useId, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { PageLayout } from '../../components/PageLayout';
import { PasswordChecks } from '../../components/PasswordChecks';
import { PATHS } from '../../lib/access';
import { api } from '../../lib/api';
import { useAuth, useProfile } from '../../lib/auth-context';
import { friendlyError } from '../../lib/errors';
import { useRouter } from '../../lib/navigation';
import { passwordChecks } from '../../lib/password';
import { useApiCall } from '../../lib/use-api';
import { ADMIN_PASSWORD_MIN, PASSWORD_MIN, validatePassword } from '../../lib/validation';

type Errors = Partial<Record<'current' | 'next' | 'confirm' | 'form', string>>;

export function ChangePasswordPage() {
  const profile = useProfile();
  const { refreshProfile, signOut } = useAuth();
  const { navigate } = useRouter();
  const call = useApiCall();
  const checksId = useId();
  const forced = profile.mustChangePassword;
  const min = profile.role === 'admin' ? ADMIN_PASSWORD_MIN : PASSWORD_MIN;

  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const checks = passwordChecks(next, profile.username, min);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const found: Errors = {};
    if (!current) found.current = forced ? 'Digite a senha provisória que você recebeu.' : 'Digite a sua senha atual.';
    const p = validatePassword(next, min) ?? (checks.every((c) => c.ok) ? null : 'A senha nova não atende às regras abaixo do campo.');
    if (p) found.next = p;
    else if (next === current) found.next = 'A senha nova precisa ser diferente da atual.';
    if (!confirm) found.confirm = 'Repita a senha nova.';
    else if (confirm !== next) found.confirm = 'As senhas não são iguais.';
    setErrors(found);
    if (Object.keys(found).length) return;

    setBusy(true);
    const result = await call(() => api.account.changePassword(current, next));
    setBusy(false);
    if (!result.ok) {
      if (result.error.code === 'invalid_credentials') setErrors({ current: forced ? 'A senha provisória não confere.' : 'A senha atual não confere.' });
      else if (result.error.code === 'weak_password') setErrors({ next: friendlyError(result.error) });
      else setErrors({ form: friendlyError(result.error) });
      return;
    }
    setCurrent('');
    setNext('');
    setConfirm('');
    setDone(true);
    await refreshProfile();
    if (forced) navigate(PATHS.home, { replace: true });
  };

  const header = forced ? (
    <Header
      title="Criar senha nova"
      actions={
        <button type="button" className="app-header__action" onClick={() => signOut()}>
          Sair
        </button>
      }
    />
  ) : (
    <Header title="Trocar senha" backTo={PATHS.account} />
  );

  return (
    <PageLayout header={header}>
      <form className="stack" onSubmit={onSubmit} noValidate aria-label="Trocar senha">
        {forced && (
          <Alert variant="info" title="Troca obrigatória" live="off">
            <p>Você entrou com uma senha provisória. Para continuar, crie uma senha nova que só você saiba.</p>
          </Alert>
        )}
        {done && !forced && (
          <Alert variant="success" title="Senha trocada">
            <p>Pronto! Sua senha foi trocada e os outros aparelhos conectados foram desconectados.</p>
          </Alert>
        )}
        <Field
          label={forced ? 'Senha provisória' : 'Senha atual'}
          name="current-password"
          type="password"
          autoComplete="current-password"
          revealable
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
          error={errors.current}
          required
        />
        <div className="stack-sm">
          <Field
            label="Senha nova"
            name="new-password"
            type="password"
            autoComplete="new-password"
            revealable
            value={next}
            onChange={(e) => setNext(e.target.value)}
            error={errors.next}
            aria-describedby={checksId}
            required
          />
          <PasswordChecks checks={checks} id={checksId} />
        </div>
        <Field
          label="Repita a senha nova"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          revealable
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={errors.confirm}
          required
        />
        {errors.form && (
          <Alert variant="error" title="Não foi possível trocar a senha">
            <p>{errors.form}</p>
          </Alert>
        )}
        <Button type="submit" block loading={busy}>
          Salvar senha nova
        </Button>
      </form>
    </PageLayout>
  );
}
