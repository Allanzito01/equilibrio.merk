import { useCallback, useEffect, useState } from 'react';
import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { api } from '../../lib/api';
import type { AuditEntry } from '../../lib/api-types';
import { friendlyError } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import { useApiCall } from '../../lib/use-api';
import { EVENT_LABEL, isAdminAlert, isSampleEntry } from './labels';

export const AUDIT_PAGE = 50;

export function SecurityTab({ onCount }: { onCount: (alerts: number) => void }) {
  const call = useApiCall();
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback(
    (result: Awaited<ReturnType<typeof api.admin.audit>>, append: boolean) => {
      if (!result.ok) {
        setError(friendlyError(result.error));
        return;
      }
      setError(null);
      setHasMore(result.data.length === AUDIT_PAGE);
      setEntries((prev) => (append && prev ? [...prev, ...result.data] : result.data));
    },
    [],
  );

  // Primeira página ao abrir a aba.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const result = await call(() => api.admin.audit({ limit: AUDIT_PAGE }));
      if (!cancelled) apply(result, false);
    })();
    return () => {
      cancelled = true;
    };
  }, [call, apply]);

  useEffect(() => {
    if (entries) onCount(entries.filter(isAdminAlert).length);
  }, [entries, onCount]);

  const loadMore = async (before: string) => {
    setBusy(true);
    const result = await call(() => api.admin.audit({ limit: AUDIT_PAGE, before }));
    setBusy(false);
    apply(result, true);
  };

  const alerts = entries?.filter(isAdminAlert) ?? [];
  const last = entries?.[entries.length - 1];

  return (
    <div className="stack">
      {alerts.length > 0 && (
        <Alert variant="error" title="Atenção: tentativas na conta de administrador" live="off">
          <p>
            {alerts.length === 1
              ? 'Houve 1 tentativa de entrada com erro na conta de administrador.'
              : `Houve ${alerts.length} tentativas de entrada com erro na conta de administrador.`}{' '}
            Se não foi você, troque a senha do administrador pelo script.
          </p>
        </Alert>
      )}
      {error && (
        <Alert variant="error">
          <p>{error}</p>
        </Alert>
      )}
      {entries === null && !error && <p className="muted">Carregando histórico…</p>}
      {entries?.length === 0 && <p className="muted">Nenhum evento registrado.</p>}
      {entries && entries.length > 0 && (
        <ul className="plain-list card audit-list" aria-label="Histórico de segurança">
          {entries.map((e) => {
            const alert = isAdminAlert(e);
            const sample = isSampleEntry(e);
            const cls = ['audit-item', alert && 'audit-item--alert', sample && 'audit-item--sample'].filter(Boolean).join(' ');
            return (
              <li key={e.id} className={cls}>
                <div className="row row--between">
                  <p className="audit-item__event">{EVENT_LABEL[e.event] ?? e.event}</p>
                  {alert && <Badge variant="danger">Conta admin</Badge>}
                  {sample && <Badge variant="neutral">Exemplo</Badge>}
                </div>
                <p className="meta">
                  {formatDateTime(e.createdAt)}
                  {e.targetUsername ? ` · conta: ${e.targetUsername}` : ''}
                  {e.actorUsername && e.actorUsername !== e.targetUsername ? ` · por: ${e.actorUsername}` : ''}
                  {e.ipTag ? ` · origem ${e.ipTag}` : ''}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      {hasMore && last && (
        <Button variant="secondary" block loading={busy} onClick={() => loadMore(last.id)}>
          Carregar mais
        </Button>
      )}
      <p className="meta">Os registros ficam guardados por 6 meses. A “origem” é um código que agrupa acessos do mesmo endereço sem mostrar o endereço.</p>
    </div>
  );
}
