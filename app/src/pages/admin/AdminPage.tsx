import { useEffect, useMemo, useState } from 'react';
import { Header } from '../../components/Header';
import { PageLayout } from '../../components/PageLayout';
import { Tabs } from '../../components/Tabs';
import { panelId } from '../../lib/tabs';
import { PATHS } from '../../lib/access';
import { api } from '../../lib/api';
import { isAdminAlert } from './labels';
import { MessagesTab } from './MessagesTab';
import { AUDIT_PAGE, SecurityTab } from './SecurityTab';
import { UsersTab } from './UsersTab';

type TabId = 'usuarios' | 'seguranca' | 'mensagens';
const TAB_LABEL: Record<TabId, string> = { usuarios: 'Usuários', seguranca: 'Segurança', mensagens: 'Mensagens' };

export function AdminPage() {
  const [tab, setTab] = useState<TabId>('usuarios');
  const [counts, setCounts] = useState<Record<TabId, number>>({ usuarios: 0, seguranca: 0, mensagens: 0 });

  const setters = useMemo(() => {
    const make = (key: TabId) => (n: number) => setCounts((c) => (c[key] === n ? c : { ...c, [key]: n }));
    return { usuarios: make('usuarios'), seguranca: make('seguranca'), mensagens: make('mensagens') };
  }, []);

  // Números das abas (alertas da conta admin e mensagens novas) já na abertura do painel.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [audit, messages] = await Promise.all([api.admin.audit({ limit: AUDIT_PAGE }), api.admin.messages()]);
      if (cancelled) return;
      if (audit.ok) setters.seguranca(audit.data.filter(isAdminAlert).length);
      if (messages.ok) setters.mensagens(messages.data.filter((m) => !m.reply).length);
    })();
    return () => {
      cancelled = true;
    };
  }, [setters]);

  return (
    <PageLayout header={<Header title="Painel do administrador" backTo={PATHS.home} />}>
      <div className="stack">
        <Tabs
          label="Seções do painel"
          selected={tab}
          onSelect={(id) => setTab(id as TabId)}
          tabs={(Object.keys(TAB_LABEL) as TabId[]).map((id) => ({ id, label: TAB_LABEL[id], count: counts[id] }))}
        />
        {/* O painel recebe foco pelo teclado (padrão WAI-ARIA de abas). */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <div role="tabpanel" id={panelId(tab)} aria-label={TAB_LABEL[tab]} tabIndex={0} className="tabpanel">
          {tab === 'usuarios' && <UsersTab onCount={setters.usuarios} />}
          {tab === 'seguranca' && <SecurityTab onCount={setters.seguranca} />}
          {tab === 'mensagens' && <MessagesTab onCount={setters.mensagens} />}
        </div>
      </div>
    </PageLayout>
  );
}
