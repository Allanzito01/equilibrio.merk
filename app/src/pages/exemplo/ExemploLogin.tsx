import { useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { BrandLogo } from '../../components/BrandLogo';
import { Field } from '../../components/Field';
import { Link } from '../../lib/router';

/** Tela de Login — SÓ VISUAL (não autentica). A tela real é do card P1 · App. */
export function ExemploLogin({ headingLevel = 1 }: { headingLevel?: 1 | 2 }) {
  const [submitted, setSubmitted] = useState(false);
  const Heading = headingLevel === 1 ? 'h1' : 'h2';

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
  };

  return (
    <div className="login">
      <div className="login__brand">
        <BrandLogo className="login__logo" />
        <Heading className="login__title">
          equilibrio<span className="login__title-tech">.merk</span>
        </Heading>
        <p className="login__subtitle">Sua lista de compras com controle de gastos.</p>
      </div>

      <form className="login__card stack" onSubmit={onSubmit} noValidate aria-label="Entrar">
        <Field
          label="Usuário"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          inputMode="text"
          defaultValue="ana.souza"
        />
        <Field label="Senha" name="password" type="password" autoComplete="current-password" revealable defaultValue="exemplo-de-senha" />
        {submitted && (
          <Alert variant="info" title="Isto é só um exemplo">
            <p>O login de verdade chega na próxima etapa.</p>
          </Alert>
        )}
        <Button type="submit" block>
          Entrar
        </Button>
        <div className="login__divider" role="separator">
          <span>ainda não tem conta?</span>
        </div>
        <Button variant="secondary" block>
          Registre-se
        </Button>
      </form>

      <p className="login__help center">
        <Link to="/exemplo">Fale com o administrador</Link>
      </p>
      <p className="login__legal center muted">
        <Link to="/exemplo">Política de privacidade</Link> · <Link to="/exemplo">Termos de uso</Link>
      </p>
    </div>
  );
}
