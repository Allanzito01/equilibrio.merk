import { useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { BrandBlock } from '../../components/BrandBlock';
import { InstallButton } from '../../components/InstallButton';
import { ThemeDisclosure } from '../../components/ThemePicker';
import { UpdateTools } from '../../components/UpdateTools';
import { Button } from '../../components/Button';
import { Captcha } from '../../components/Captcha';
import { Field } from '../../components/Field';
import { MockModeNotice } from '../../components/MockModeNotice';
import { PageLayout } from '../../components/PageLayout';
import { PATHS } from '../../lib/access';
import { isMockEnabled } from '../../lib/api';
import { useAuth } from '../../lib/auth-context';
import { CAPTCHA_MISSING, useCaptcha } from '../../lib/captcha';
import { friendlyError } from '../../lib/errors';
import { useRouter } from '../../lib/navigation';
import { Link } from '../../lib/router';
import { normalizeUsername } from '../../lib/validation';

export function LoginPage() {
  const { state, signIn } = useAuth();
  const { navigate } = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();
  const notice = state.status === 'signed_out' ? state.notice : undefined;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!username.trim() || !password) {
      setError('Preencha o usuário e a senha.');
      return;
    }
    if (captcha.enabled && !captcha.token) {
      setError(CAPTCHA_MISSING);
      return;
    }
    setBusy(true);
    const result = await signIn({
      username: normalizeUsername(username),
      password,
      ...(captcha.enabled && captcha.token ? { captchaToken: captcha.token } : {}),
    });
    setBusy(false);
    if (result.ok) return; // a guarda de rota leva para o lugar certo
    if (captcha.enabled) captcha.reset(); // o token só vale uma vez
    if (result.error.code === 'pending_approval') {
      navigate(PATHS.pending);
      return;
    }
    setPassword('');
    setError(friendlyError(result.error));
  };

  return (
    <PageLayout>
      <div className="login">
        <BrandBlock />
        {notice && (
          <Alert variant="warning" title="Atenção">
            <p>{notice}</p>
          </Alert>
        )}
        <form className="login__card stack" onSubmit={onSubmit} noValidate aria-label="Entrar">
          <Field
            label="Usuário"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
          <Field
            label="Senha"
            name="password"
            type="password"
            autoComplete="current-password"
            revealable
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          <Captcha onToken={captcha.setToken} resetKey={captcha.resetKey} />
          {error && (
            <Alert variant="error" title="Não foi possível entrar">
              <p>{error}</p>
            </Alert>
          )}
          <Button type="submit" block loading={busy}>
            Entrar
          </Button>
          <div className="login__divider" role="separator">
            <span>ainda não tem conta?</span>
          </div>
          <Link className="btn btn--secondary btn--block" to={PATHS.register}>
            Registre-se
          </Link>
        </form>
        <InstallButton />
        <p className="login__help center">
          <Link to={PATHS.contact}>Fale com o administrador</Link>
        </p>
        {isMockEnabled() && <MockModeNotice />}
        <p className="login__legal center muted">
          <Link to={PATHS.privacy}>Política de privacidade</Link> · <Link to={PATHS.terms}>Termos de uso</Link>
        </p>
        <ThemeDisclosure />
        <UpdateTools variant="discreet" />
      </div>
    </PageLayout>
  );
}
