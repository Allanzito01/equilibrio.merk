export function BrandBlock({ headingLevel = 1 }: { headingLevel?: 1 | 2 }) {
  const Heading = headingLevel === 1 ? 'h1' : 'h2';
  return (
    <div className="login__brand">
      <span className="login__logo" aria-hidden="true">
        e.
      </span>
      <Heading className="login__title">
        equilibrio<span className="login__title-tech">.merk</span>
      </Heading>
      <p className="login__subtitle">Sua lista de compras com controle de gastos.</p>
    </div>
  );
}
