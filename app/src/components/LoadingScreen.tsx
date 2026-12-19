export function LoadingScreen({ label = 'Carregando…' }: { label?: string }) {
  return (
    <div className="loading-screen" role="status" aria-live="polite">
      <span className="btn__spinner loading-screen__spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
