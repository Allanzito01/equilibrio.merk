import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { PageLayout } from '../../components/PageLayout';
import { PATHS } from '../../lib/access';
import type { ShareOpenOutput } from '../../lib/api-types';
import { friendlyError } from '../../lib/errors';
import { formatDateTime } from '../../lib/format';
import { ListsContext, useListsState } from '../../lib/lists/context';
import { BIDI_MARKS, cleanName } from '../../lib/lists/ops';
import { listContent } from '../../lib/lists/selectors';
import { ListsStore, newId } from '../../lib/lists/store';
import { Link } from '../../lib/router';
import { createShopperBackend, leaveShare, type ShopperMeta } from '../../lib/share/backend';
import { callShare } from '../../lib/share/client';
import {
  captureShareCode,
  clearShopperStorage,
  forgetShareCode,
  hasExpiredShopperSession,
  loadShopperSession,
  storedShopperQueueLength,
  NICKNAME_MAX,
  peekShareCode,
  saveShopperSession,
  SHOPPER_KEYS,
  type ShopperSession,
} from '../../lib/share/session';
import { ListScreen } from '../lists/ListPage';

/** D7: quem recebe o link também busca as mudanças a cada 10 s (tela aberta e visível). */
export const SHOPPER_POLL_MS = 10_000;

type Phase =
  | { kind: 'notice'; code: string }
  | { kind: 'list'; session: ShopperSession; notice?: string }
  | { kind: 'ended'; title: string; text: string }
  | { kind: 'none' };

const EXPIRED_TITLE = 'Este link não vale mais';
const ASK_NEW = 'Se precisar, peça um link novo para quem enviou a lista.';

/** Mesmo texto do fim da sessão (D9) para as alterações que não foram enviadas (QA-43). */
function discardedText(lost: number): string {
  if (!lost) return '';
  return lost === 1 ? 'A alteração que ainda não tinha sido enviada foi descartada. ' : `As ${lost} alterações que ainda não tinham sido enviadas foram descartadas. `;
}

function initialPhase(): Phase {
  const code = peekShareCode();
  if (code === '') {
    forgetShareCode();
    return { kind: 'ended', title: EXPIRED_TITLE, text: `O link foi cancelado, expirou ou está incompleto. ${ASK_NEW}` };
  }
  if (code) return { kind: 'notice', code };
  const session = loadShopperSession();
  if (session) return { kind: 'list', session };
  if (hasExpiredShopperSession()) {
    const lost = storedShopperQueueLength(); // QA-43: conta antes de apagar
    clearShopperStorage();
    return { kind: 'ended', title: EXPIRED_TITLE, text: `O link expirou. ${discardedText(lost)}${ASK_NEW}` };
  }
  return { kind: 'none' };
}

/** /compartilhada — tela de quem recebe o link (sem login). */
export function SharedListPage() {
  const [phase, setPhase] = useState<Phase>(initialPhase);

  // Um link novo colado com a tela aberta: lê o código e mostra o aviso de novo.
  useEffect(() => {
    const onHash = () => {
      captureShareCode();
      const code = peekShareCode();
      if (code === '') {
        forgetShareCode();
        setPhase({ kind: 'ended', title: EXPIRED_TITLE, text: `O link está incompleto. ${ASK_NEW}` });
      } else if (code) setPhase({ kind: 'notice', code });
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (phase.kind === 'notice') return <ShopperNotice code={phase.code} onDone={setPhase} />;
  if (phase.kind === 'list') return <ShopperList key={phase.session.localId} session={phase.session} notice={phase.notice} onEnd={setPhase} />;
  return (
    <PageLayout header={<Header title="Lista compartilhada" />}>
      <div className="stack">
        {phase.kind === 'ended' ? (
          <Alert variant="warning" title={phase.title}>
            <p>{phase.text}</p>
          </Alert>
        ) : (
          <p>Para abrir uma lista compartilhada, use o link que você recebeu.</p>
        )}
        <ShopperLinks />
      </div>
    </PageLayout>
  );
}

function ShopperLinks() {
  return (
    <p className="meta shared__links">
      <Link to={PATHS.contact}>Fale com o administrador</Link> · <Link to={PATHS.terms}>Termos de Uso</Link> ·{' '}
      <Link to={PATHS.privacy}>Política de Privacidade</Link>
    </p>
  );
}

/**
 * QA-43: antes de trocar de link, tenta enviar a fila da sessão anterior (com prazo) e libera a
 * vaga dela. Devolve quantas alterações sobraram (essas são descartadas, com aviso).
 */
async function flushOldSession(): Promise<{ lost: number; unconfirmed: boolean }> {
  const queued = storedShopperQueueLength();
  const old = loadShopperSession(); // null se venceu: aí não há para onde enviar
  if (!old) return { lost: queued, unconfirmed: false };
  let lost = queued;
  let unconfirmed = false;
  if (queued) {
    const quiet = { onExpired: () => undefined, onMeta: () => undefined };
    const previous = new ListsStore(`shopper:${old.localId}`, createShopperBackend(old.token, quiet), undefined, { keys: SHOPPER_KEYS });
    lost = await previous.sendPendingNow().catch(() => previous.pendingCount);
    unconfirmed = previous.lastFlushUnconfirmed; // QA-47: passou do prazo com o envio no ar
    previous.discard();
  }
  // QA-46: o leave só libera a vaga; não segura a tela nova.
  void leaveShare(old.token).catch(() => undefined);
  return { lost, unconfirmed };
}

/** QA-47: envio da fila antiga sem resposta no prazo — pode ter chegado, pode não ter. */
function unconfirmedText(n: number): string {
  return n === 1
    ? 'A alteração que ainda estava sendo enviada pode não ter sido enviada. Confira a lista anterior, se ainda tiver o link.'
    : `As ${n} alterações que ainda estavam sendo enviadas podem não ter sido enviadas. Confira a lista anterior, se ainda tiver o link.`;
}

/* ---------- aviso-comprador-link (Avisos §5, texto exato) ---------- */

function ShopperNotice({ code, onDone }: { code: string; onDone: (p: Phase) => void }) {
  const [nickname, setNickname] = useState('');
  const [adult, setAdult] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nickError, setNickError] = useState<string | null>(null);
  const [adultError, setAdultError] = useState<string | null>(null);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const nick = cleanName(nickname.replace(BIDI_MARKS, '')); // QA-39: o banco também tira
    const tooLong = Array.from(nick).length > NICKNAME_MAX ? `O apelido pode ter até ${NICKNAME_MAX} caracteres.` : null;
    const noAdult = adult ? null : 'Confirme que você tem 18 anos ou mais para continuar.';
    setNickError(tooLong);
    setAdultError(noAdult);
    if (tooLong || noAdult) return;
    setBusy(true);
    setError(null);
    const result = await callShare<ShareOpenOutput>({ action: 'open', code, ...(nick ? { nickname: nick } : {}), accept18: true, acceptTerms: true });
    setBusy(false);
    if (result.kind === 'ok' && typeof result.data?.sessionToken === 'string' && typeof result.data.expiresAt === 'string') {
      // Um link novo substitui a sessão anterior deste aparelho (a vaga dela é liberada).
      // QA-43: antes, tenta enviar o que ficou na fila do link anterior; o que sobrar é avisado.
      setBusy(true);
      const { lost, unconfirmed } = await flushOldSession();
      setBusy(false);
      clearShopperStorage();
      const session: ShopperSession = { v: 1, token: result.data.sessionToken, expiresAt: result.data.expiresAt, localId: newId(), nickname: nick || null };
      saveShopperSession(session);
      forgetShareCode();
      onDone({ kind: 'list', session, ...(lost ? { notice: `Do link anterior: ${unconfirmed ? unconfirmedText(lost) : discardedText(lost)}`.trim() } : {}) });
      return;
    }
    if (result.kind === 'network') {
      setError('Sem internet. Para abrir o link pela primeira vez é preciso estar conectado.');
      return;
    }
    if (result.kind === 'error' && result.code === 'share_expired') {
      forgetShareCode();
      onDone({ kind: 'ended', title: EXPIRED_TITLE, text: `O link foi cancelado ou expirou. ${ASK_NEW}` });
      return;
    }
    if (result.kind === 'error' && result.code === 'share_full') {
      setError('Este link já foi aberto em muitos aparelhos. Peça para quem enviou a lista gerar outro link.');
      return;
    }
    setError(result.kind === 'error' ? friendlyError({ code: result.code as never, message: result.message }) : 'Algo deu errado. Tente de novo em instantes.');
  };

  return (
    <PageLayout header={<Header title="Lista compartilhada" />}>
      <form className="card stack shared-notice" onSubmit={(e) => void onSubmit(e)} noValidate aria-labelledby="aviso-comprador">
        <h2 className="card__title" id="aviso-comprador">
          Você recebeu uma lista de compras
        </h2>
        <p>
          Com este link você pode ver e alterar esta lista: marcar itens, colocar preços, mudar quantidades, incluir e remover
          itens. Suas alterações ficam marcadas e quem enviou a lista vê tudo na hora.
        </p>
        <ul className="shared-notice__list">
          <li>Não é preciso criar conta. O apelido é opcional — não use seu nome completo.</li>
          <li>Os valores são apenas um cálculo com os preços informados. Confira sempre no caixa.</li>
          <li>O link vale por 7 dias ou até a compra ser finalizada.</li>
          <li>Uso permitido só para maiores de 18 anos.</li>
        </ul>
        <Field
          label="Apelido (opcional)"
          hint="Aparece para quem enviou a lista, junto das suas alterações."
          autoComplete="off"
          maxLength={NICKNAME_MAX * 2}
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          error={nickError}
        />
        <div className="stack-sm">
          <Checkbox label="Tenho 18 anos ou mais." checked={adult} onChange={(e) => setAdult(e.target.checked)} aria-invalid={adultError ? true : undefined} />
          {adultError && (
            <p className="field__error" role="alert">
              {adultError}
            </p>
          )}
        </div>
        <p>
          Ao continuar, você concorda com os <Link to={PATHS.terms}>Termos de Uso</Link> e a{' '}
          <Link to={PATHS.privacy}>Política de Privacidade</Link>.
        </p>
        {error && (
          <Alert variant="error">
            <p>{error}</p>
          </Alert>
        )}
        <Button type="submit" block loading={busy}>
          Continuar
        </Button>
        <p className="meta">
          <Link to={PATHS.contact}>Fale com o administrador</Link>
        </p>
      </form>
    </PageLayout>
  );
}

/* ---------- a lista pelo link ---------- */

function ShopperList({ session, notice, onEnd }: { session: ShopperSession; notice?: string; onEnd: (p: Phase) => void }) {
  const [meta, setMeta] = useState<ShopperMeta>({ marketName: null, expiresAt: session.expiresAt });
  // Um aviso de fim por vez (a leitura e o envio podem notar juntos que a sessão morreu).
  const [store] = useState(() => {
    let ended = false;
    const hooks = {
      onExpired: () => {
        if (ended) return;
        ended = true;
        queueMicrotask(() => end());
      },
      onMeta: (m: ShopperMeta) => setMeta(m),
    };
    const created = new ListsStore(`shopper:${session.localId}`, createShopperBackend(session.token, hooks), undefined, { keys: SHOPPER_KEYS });
    // D9: a sessão morreu (cancelado, expirado, finalizado): apaga a fila com aviso.
    function end() {
      const lost = created.pendingCount;
      created.discard();
      clearShopperStorage();
      onEnd({
        kind: 'ended',
        title: EXPIRED_TITLE,
        text: `O link foi cancelado ou expirou. ${discardedText(lost)}${ASK_NEW}`,
      });
    }
    created.setSessionEndedHandler(() => hooks.onExpired());
    return created;
  });

  useEffect(() => {
    store.start();
    return () => store.stop();
  }, [store]);

  // D7: busca as mudanças a cada 10 s, com a aba visível e internet.
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && navigator.onLine !== false) void store.refresh();
    }, SHOPPER_POLL_MS);
    return () => clearInterval(timer);
  }, [store]);

  const leave = useCallback(async () => {
    store.discard();
    await leaveShare(session.token).catch(() => undefined);
    clearShopperStorage();
    onEnd({ kind: 'ended', title: 'Você saiu desta lista', text: 'Ela não aparece mais neste aparelho. Para abrir de novo, use o link que você recebeu.' });
  }, [store, session.token, onEnd]);

  return (
    <ListsContext.Provider value={store}>
      <ShopperListBody meta={meta} notice={notice} onLeave={leave} />
    </ListsContext.Provider>
  );
}

function ShopperListBody({ meta, notice, onLeave }: { meta: ShopperMeta; notice?: string; onLeave: () => Promise<void> }) {
  const { view, loadError, pending } = useListsState();
  const listId = view?.lists[0]?.id ?? '';
  const content = useMemo(() => (view && listId ? listContent(view, listId) : null), [view, listId]);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!content) {
    return (
      <PageLayout header={<Header title="Lista compartilhada" />}>
        <div className="stack">
          {loadError ? (
            <Alert variant="error">
              <p>{loadError}</p>
            </Alert>
          ) : (
            <p className="muted">Carregando a lista…</p>
          )}
          <ShopperLinks />
        </div>
      </PageLayout>
    );
  }

  const top = (
    <>
    {notice && (
      <Alert variant="warning" title="Alterações não enviadas">
        <p>{notice}</p>
      </Alert>
    )}
    <div className="card stack-sm shared-info">
      <p>
        <strong>Lista compartilhada com você.</strong> Quando terminar, avise quem enviou a lista para finalizar a compra.
      </p>
      {meta.marketName && (
        <p className="meta" data-testid="shared-market">
          Mercado: <strong><bdi>{meta.marketName}</bdi></strong>
        </p>
      )}
      <p className="meta">O link vale até {formatDateTime(meta.expiresAt)} ou até a compra ser finalizada.</p>
    </div>
    </>
  );

  const bottom = (
    <div className="card stack-sm">
      {confirming ? (
        <ConfirmBox
          text={
            pending
              ? `A lista deixa de aparecer neste aparelho. ${pending === 1 ? '1 alteração ainda não foi enviada e será descartada.' : `${pending} alterações ainda não foram enviadas e serão descartadas.`}`
              : 'A lista deixa de aparecer neste aparelho. Para abrir de novo, use o link que você recebeu.'
          }
          yes="Sim, sair desta lista"
          busy={busy}
          onYes={() => {
            setBusy(true);
            void onLeave();
          }}
          onCancel={() => setConfirming(false)}
        />
      ) : (
        <Button variant="ghost" className="btn--ghost-danger" block onClick={() => setConfirming(true)}>
          Sair desta lista
        </Button>
      )}
      <ShopperLinks />
    </div>
  );

  return <ListScreen content={content} mode="shopper" top={top} bottom={bottom} />;
}
