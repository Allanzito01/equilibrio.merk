import { useId, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Captcha } from '../../components/Captcha';
import { Checkbox } from '../../components/Checkbox';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { Markdown, MarkdownInline } from '../../components/Markdown';
import { MockModeNotice } from '../../components/MockModeNotice';
import { PageLayout } from '../../components/PageLayout';
import { PasswordChecks } from '../../components/PasswordChecks';
import { PATHS } from '../../lib/access';
import { api, isMockEnabled } from '../../lib/api';
import { CAPTCHA_MISSING, useCaptcha } from '../../lib/captcha';
import { friendlyError } from '../../lib/errors';
import { getDeclaration, getNotice, TERMS_VERSION } from '../../lib/legal';
import { useRouter } from '../../lib/navigation';
import { passwordChecks } from '../../lib/password';
import { Link } from '../../lib/router';
import { normalizeUsername, validatePassword, validateUsername } from '../../lib/validation';

type Errors = Partial<Record<'username' | 'password' | 'confirm' | 'boxes' | 'form', string>>;

export function RegisterPage() {
  const { navigate } = useRouter();
  const checksId = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [age, setAge] = useState(false);
  const [responsibility, setResponsibility] = useState(false);
  const [terms, setTerms] = useState(false);
  const [website, setWebsite] = useState(''); // honeypot
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const captcha = useCaptcha();

  const ageNotice = getNotice('aviso-cadastro-idade') ?? '**Atenção: somente para maiores de 18 anos.**';
  const checks = passwordChecks(password, username);

  const validate = (): Errors => {
    const next: Errors = {};
    const u = validateUsername(username);
    if (u) next.username = u;
    const p = validatePassword(password) ?? (checks.every((c) => c.ok) ? null : 'A senha não atende às regras abaixo do campo.');
    if (p) next.password = p;
    if (!confirm) next.confirm = 'Repita a senha.';
    else if (confirm !== password) next.confirm = 'As senhas não são iguais.';
    if (!age || !responsibility || !terms) next.boxes = 'Marque as três caixas para concluir o cadastro.';
    return next;
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const found = validate();
    if (Object.keys(found).length === 0 && captcha.enabled && !captcha.token) found.form = CAPTCHA_MISSING;
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    const result = await api.register({
      username: normalizeUsername(username),
      password,
      confirmAge: true,
      confirmResponsibility: true,
      acceptTerms: true,
      termsVersion: TERMS_VERSION,
      website: website as '',
      ...(captcha.enabled && captcha.token ? { captchaToken: captcha.token } : {}),
    });
    setBusy(false);
    if (result.ok) {
      navigate(PATHS.pending);
      return;
    }
    if (captcha.enabled) captcha.reset(); // o token só vale uma vez
    const message = friendlyError(result.error);
    if (result.error.code === 'username_taken') setErrors({ username: message });
    else if (result.error.code === 'weak_password') setErrors({ password: message });
    else setErrors({ form: message });
  };

  return (
    <PageLayout header={<Header title="Criar conta" backTo={PATHS.login} />}>
      <form className="stack" onSubmit={onSubmit} noValidate aria-label="Criar conta">
        <Alert variant="warning" live="off">
          <Markdown source={ageNotice} />
        </Alert>

        <Field
          label="Nome de usuário"
          hint="De 3 a 30 caracteres: letras sem acento, números, ponto, hífen ou sublinhado. Invente um — não use seu nome verdadeiro."
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={30}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          onBlur={() => username && setErrors((prev) => ({ ...prev, username: validateUsername(username) ?? undefined }))}
          error={errors.username}
          required
        />

        <div className="stack-sm">
          <Field
            label="Senha"
            name="new-password"
            type="password"
            autoComplete="new-password"
            revealable
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            error={errors.password}
            aria-describedby={checksId}
            required
          />
          <PasswordChecks checks={checks} id={checksId} />
        </div>

        <Field
          label="Repita a senha"
          name="confirm-password"
          type="password"
          autoComplete="new-password"
          revealable
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          error={errors.confirm}
          required
        />

        <fieldset className="card stack-sm" aria-describedby={errors.boxes ? 'erro-caixas' : undefined}>
          <legend className="sr-only">Declarações obrigatórias</legend>
          <Checkbox
            checked={age}
            onChange={(e) => setAge(e.target.checked)}
            label={getDeclaration('declaracao-idade') ?? 'Tenho 18 anos ou mais.'}
          />
          <Checkbox
            checked={responsibility}
            onChange={(e) => setResponsibility(e.target.checked)}
            label={getDeclaration('declaracao-responsabilidade') ?? 'Declaro que as informações são verdadeiras.'}
          />
          <Checkbox
            checked={terms}
            onChange={(e) => setTerms(e.target.checked)}
            label={<MarkdownInline source={getDeclaration('declaracao-aceite') ?? 'Li e aceito os Termos de Uso e a Política de Privacidade.'} newTab />}
          />
          {errors.boxes && (
            <p className="field__error" id="erro-caixas">
              {errors.boxes}
            </p>
          )}
        </fieldset>

        {/* Honeypot: invisível e ignorado por leitores de tela e teclado; robôs costumam preencher. */}
        <div className="hp" aria-hidden="true">
          <label>
            Não preencha este campo
            <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
          </label>
        </div>

        <Captcha onToken={captcha.setToken} resetKey={captcha.resetKey} />
        {errors.form && (
          <Alert variant="error" title="Não foi possível concluir">
            <p>{errors.form}</p>
          </Alert>
        )}

        <Button type="submit" block loading={busy}>
          Criar conta
        </Button>
        <p className="center">
          Já tem conta? <Link to={PATHS.login}>Entrar</Link>
        </p>
      </form>
      {isMockEnabled() && <MockModeNotice />}
    </PageLayout>
  );
}
