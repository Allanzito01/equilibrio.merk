import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from '../../components/Alert';
import { Badge } from '../../components/Badge';
import { Button } from '../../components/Button';
import { CopyButton } from '../../components/CopyButton';
import { api } from '../../lib/api';
import type { AdminUser } from '../../lib/api-types';
import { friendlyError } from '../../lib/errors';
import { formatDate, formatDateTime } from '../../lib/format';
import { useApiCall } from '../../lib/use-api';
import { useApiQuery } from '../../lib/use-api-query';
import { sortUsers, statusBadge } from './labels';

type Pending = { userId: string; action: 'deactivate' | 'temp_password' } | null;

export function UsersTab({ onCount }: { onCount: (pending: number) => void }) {
  const call = useApiCall();
  const request = useCallback(() => api.admin.listUsers(), []);
  const { data, error: loadError, reload } = useApiQuery<AdminUser[]>(request);
  const users = useMemo(() => (data ? sortUsers(data) : null), [data]);
  const [actionError, setActionError] = useState<string | null>(null);
  const error = actionError ?? loadError;
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<Pending>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [temp, setTemp] = useState<{ username: string; password: string } | null>(null);

  useEffect(() => {
    if (data) onCount(data.filter((u) => u.status === 'pending').length);
  }, [data, onCount]);

  const run = async (user: AdminUser, action: 'activate' | 'deactivate' | 'temp_password') => {
    setBusyId(user.id);
    setNotice(null);
    setActionError(null);
    setConfirming(null);
    const result =
      action === 'activate'
        ? await call(() => api.admin.activate(user.id))
        : action === 'deactivate'
          ? await call(() => api.admin.deactivate(user.id))
          : await call(() => api.admin.tempPassword(user.id));
    setBusyId(null);
    if (!result.ok) {
      setActionError(friendlyError(result.error));
      return;
    }
    if (action === 'temp_password' && result.data && typeof result.data === 'object' && 'tempPassword' in result.data) {
      setTemp({ username: user.username, password: String(result.data.tempPassword) });
    } else {
      setNotice(action === 'activate' ? `A conta "${user.username}" foi ativada.` : `A conta "${user.username}" foi desativada e saiu de todos os aparelhos.`);
    }
    reload();
  };

  return (
    <div className="stack">
      {temp && (
        <Alert variant="warning" title={`Senha provisória de "${temp.username}"`}>
          <p>Anote agora e entregue à pessoa. Ela <strong>não será mostrada de novo</strong>. No primeiro acesso, a pessoa vai criar uma senha nova.</p>
          <code className="secret" aria-label="Senha provisória">
            {temp.password}
          </code>
          <div className="stack-sm">
            <CopyButton text={temp.password} label="Copiar senha" />
            <Button variant="ghost" block onClick={() => setTemp(null)}>
              Pronto, já anotei
            </Button>
          </div>
        </Alert>
      )}
      {notice && (
        <Alert variant="success">
          <p>{notice}</p>
        </Alert>
      )}
      {error && (
        <Alert variant="error">
          <p>{error}</p>
        </Alert>
      )}
      {users === null && !error && <p className="muted">Carregando usuários…</p>}
      {users?.length === 0 && <p className="muted">Nenhum usuário ainda.</p>}
      <ul className="plain-list stack-sm" aria-label="Usuários">
        {users?.map((user) => {
          const badge = statusBadge(user);
          const isAdmin = user.role === 'admin';
          const busy = busyId === user.id;
          return (
            <li key={user.id} className="card stack-sm">
              <div className="row row--between">
                <strong className="page-title">{user.username}</strong>
                <div className="row">
                  {isAdmin && <Badge variant="info">Administrador</Badge>}
                  <Badge variant={badge.variant}>{badge.label}</Badge>
                </div>
              </div>
              <p className="meta">
                Criada em {formatDate(user.createdAt)} · Último acesso: {formatDateTime(user.lastSeenAt)}
              </p>
              {isAdmin ? (
                <p className="meta">Contas de administrador só são gerenciadas pelo script.</p>
              ) : (
                <div className="stack-sm">
                  {user.status !== 'active' && (
                    <Button block loading={busy} onClick={() => run(user, 'activate')} aria-label={`Ativar ${user.username}`}>
                      Ativar
                    </Button>
                  )}
                  {user.status === 'active' && (
                    <Button
                      variant="secondary"
                      block
                      disabled={busy}
                      onClick={() => setConfirming({ userId: user.id, action: 'deactivate' })}
                      aria-label={`Desativar ${user.username}`}
                    >
                      Desativar
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    block
                    disabled={busy}
                    onClick={() => setConfirming({ userId: user.id, action: 'temp_password' })}
                    aria-label={`Gerar senha provisória para ${user.username}`}
                  >
                    Gerar senha provisória
                  </Button>
                  {confirming?.userId === user.id && (
                    <div className="confirm" role="group" aria-label="Confirmação">
                      <p>
                        {confirming.action === 'deactivate'
                          ? `Desativar "${user.username}"? A pessoa sai na hora de todos os aparelhos.`
                          : `Gerar uma senha provisória para "${user.username}"? A senha atual deixa de valer e a pessoa sai de todos os aparelhos.`}
                      </p>
                      <div className="stack-sm">
                        <Button
                          variant={confirming.action === 'deactivate' ? 'danger' : 'primary'}
                          block
                          loading={busy}
                          onClick={() => run(user, confirming.action)}
                        >
                          {confirming.action === 'deactivate' ? 'Sim, desativar' : 'Sim, gerar senha'}
                        </Button>
                        <Button variant="ghost" block onClick={() => setConfirming(null)}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
