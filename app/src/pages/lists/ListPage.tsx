import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { IconError } from '../../components/Icon';
import { ItemNameCombobox } from '../../components/lists/ItemNameCombobox';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { Sheet } from '../../components/Sheet';
import { PickDialog } from '../../components/lists/PickDialog';
import { GroupToast } from '../../components/lists/GroupToast';
import { SwipeRow } from '../../components/lists/SwipeRow';
import { UndoToast } from '../../components/lists/UndoToast';
import { useDeleteWithUndo, type DeleteWithUndo } from '../../lib/lists/use-delete-undo';
import type { Placement } from '../../lib/categories/group';
import { setAutoGroup, useAutoGroup } from '../../lib/categories/setting';
import { useGroupOps, type GroupOps } from '../../lib/categories/use-auto-group';
import { PriceMic } from '../../components/lists/PriceMic';
import { SelectField } from '../../components/SelectField';
import { TotalFooter } from '../../components/TotalFooter';
import { comparePath, PATHS, purchasePath } from '../../lib/access';
import { UNITS, type ListItem, type ListOp, type ListSection, type Unit } from '../../lib/api-types';
import { formatBRL } from '../../lib/format';
import { useListsState, useListsStore } from '../../lib/lists/context';
import {
  cartTotal,
  DECIMAL_UNITS,
  formatQuantity,
  lineCents,
  parsePriceCents,
  parseQuantity,
  PRICE_MAX_CENTS,
  priceInputValue,
  quantityInputProblem,
  UNIT_LABEL,
} from '../../lib/lists/money';
import { cleanName, isolate, ITEM_NAME_MAX, LIST_NAME_MAX } from '../../lib/lists/ops';
import { formatDayMonth, formatUnitPrice } from '../../lib/lists/price-format';
import { estimateWithHistory, lastPriceFor, lastPriceUse, type LastPrice, type LastPriceUse, type PriceIndex } from '../../lib/lists/prices';
import { listContent, marketById, shoppingOrder, sortedMarkets, summarize, type ListContent } from '../../lib/lists/selectors';
import { useListPrices } from '../../lib/lists/use-prices';
import { useVoice } from '../../lib/voice/useVoice';
import { MicButton, VoiceHint, VoicePanel } from '../../components/lists/Voice';
import { newId } from '../../lib/lists/store';
import { useRouter, useSearchParam } from '../../lib/navigation';
import { Link } from '../../lib/router';
import { ListSettings } from './ListSettings';
import { SharePanel } from './SharePanel';
import { shopperMark, useSharePolling } from '../../lib/share/owner';

const NO_SECTION = '';
const NO_MARKET = '';
const UNIT_OPTIONS = UNITS.map((u) => ({ value: u, label: UNIT_LABEL[u] }));

/** Parte 3: resumo de preços da lista aberta, para a linha e o editor do item. */
interface PriceInfo {
  index: PriceIndex;
  marketId: string | null;
  /** Data dos preços quando vêm do cache do aparelho. */
  staleSince: string | null;
}
const PriceContext = createContext<PriceInfo>({ index: new Map(), marketId: null, staleSince: null });

/**
 * Parte 4: a mesma tela serve ao dono e a quem recebe o link. No modo `shopper` somem o que é só
 * do dono (D4/D5): sublistas (criar/renomear/apagar), mercados, comparar, último preço, ajustes,
 * finalizar e compartilhar.
 */
type ListMode = 'owner' | 'shopper';
const ModeContext = createContext<ListMode>('owner');

/**
 * Arrastar para a esquerda (ou "Mais ações"): Excluir e "Não tem no mercado". Uma linha aberta por vez.
 */
interface RowActions {
  openId: string | null;
  setOpenId: (id: string | null) => void;
  remove: DeleteWithUndo['remove'];
}
const RowContext = createContext<RowActions>({ openId: null, setOpenId: () => {}, remove: () => {} });

const historyNote = (n: number) => (n === 0 ? undefined : n === 1 ? 'inclui 1 preço do histórico' : `inclui ${n} preços do histórico`);

/** /lista?id=… — itens, sublistas, total do carrinho e finalizar compra. */
export function ListPage() {
  const id = useSearchParam('id') ?? '';
  const { view, loadError } = useListsState();
  const content = view ? listContent(view, id) : null;

  if (!view || !content) {
    return (
      <PageLayout header={<Header title="Lista" backTo={PATHS.home} />}>
        <div className="stack">
          <SyncStatus />
          {!view && !loadError && <p className="muted">Carregando a lista…</p>}
          {!view && loadError && (
            <Alert variant="error">
              <p>{loadError}</p>
            </Alert>
          )}
          {view && (
            <Alert variant="warning" title="Lista não encontrada">
              <p>Ela pode ter sido apagada ou estar na lixeira.</p>
            </Alert>
          )}
          <Link className="btn btn--secondary btn--block" to={PATHS.home}>
            Voltar para Minhas listas
          </Link>
        </div>
      </PageLayout>
    );
  }
  return <ListScreen content={content} />;
}

export function ListScreen({
  content,
  mode = 'owner',
  top,
  bottom,
}: {
  content: ListContent;
  mode?: ListMode;
  /** Modo shopper: avisos no topo e ações no fim (sair, fale com o administrador). */
  top?: ReactNode;
  bottom?: ReactNode;
}) {
  const owner = mode === 'owner';
  const store = useListsStore();
  const [status, setStatus] = useState('');
  const mutate = (ops: ListOp[], ok?: string) => {
    const result = store.mutate(ops);
    setStatus(result.ok ? (ok ?? '') : result.message);
    return result.ok;
  };
  // Excluir com "Desfazer" (5 s). No link (sem item.restore), a exclusão só é enviada quando o aviso some.
  const deletion = useDeleteWithUndo(owner ? 'restore' : 'defer', mutate, setStatus);
  const { list, sections, loose, items } = deletion.hidden.size ? withoutItems(content, deletion.hidden) : content;
  const [openId, setOpenId] = useState<string | null>(null);
  const rowActions = useMemo<RowActions>(() => ({ openId, setOpenId, remove: deletion.remove }), [openId, deletion.remove]);
  const [editingList, setEditingList] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const { view } = useListsState();
  const prices = useListPrices(list.id, items);
  const marketId = list.marketId ?? null;
  const market = view ? marketById(view, marketId) : null;
  const estimate = estimateWithHistory(items, prices.index, marketId);
  const priceInfo: PriceInfo = { index: prices.index, marketId, staleSince: prices.staleSince };
  useSharePolling(list.id, owner); // D7: com o link ativo, busca as mudanças a cada 10 s
  // Grupos automáticos: a memória da conta é recarregada ao abrir a lista (o cache vale enquanto isso).
  useEffect(() => {
    if (owner) void store.loadCategories();
  }, [store, owner, list.id]);
  const groupOps = useGroupOps(list.id, owner);
  const autoGroupOn = useAutoGroup();
  const [placed, setPlaced] = useState<Placement[] | null>(null);
  const closeToast = useCallback(() => setPlaced(null), [setPlaced]);
  const liveIn = (sectionId: string) => items.filter((i) => i.sectionId === sectionId).length;

  return (
    <PageLayout
      header={<Header title={list.name} backTo={owner ? PATHS.home : undefined} />}
      dock={
        <>
          {deletion.toast && (
            <UndoToast key={deletion.toast.key} name={deletion.toast.name} focus={deletion.toast.focus} onUndo={deletion.undo} onClose={deletion.dismiss} />
          )}
          <TotalFooter
            totalLabel="No carrinho"
            totalCents={cartTotal(items)}
            limitCents={list.limitCents}
            estimateCents={estimate.cents}
            estimateNote={historyNote(estimate.fromHistory)}
          />
        </>
      }
    >
      <ModeContext.Provider value={mode}>
      <PriceContext.Provider value={priceInfo}>
      <RowContext.Provider value={rowActions}>
      <div className="stack">
        <SyncStatus />
        {top}
        <QuickAdd
          listId={list.id}
          sections={sections.map((s) => s.section)}
          status={status}
          onStatus={setStatus}
          groupOps={groupOps}
          onGrouped={(p) => setPlaced(p.length ? p : null)}
          notice={
            placed && (
              <GroupToast
                key={placed.map((p) => p.itemId).join()}
                placed={placed}
                sections={sections.map((s) => s.section)}
                liveIn={liveIn}
                mutate={mutate}
                onClose={closeToast}
              />
            )
          }
        />

        {items.length === 0 && <p className="muted">A lista está vazia. Adicione o primeiro item acima.</p>}

        {loose.length > 0 && (
          <section className="sublist" aria-labelledby="sem-sublista">
            <header className="sublist__header">
              <h2 className="sublist__title" id="sem-sublista">
                {sections.length ? 'Sem sublista' : 'Itens'}
              </h2>
              <SectionMeta items={loose} />
            </header>
            <ItemList items={loose} sections={sections.map((s) => s.section)} mutate={mutate} />
          </section>
        )}

        {sections.map(({ section, items: sectionItems }) => (
          <SectionBlock
            key={section.id}
            section={section}
            items={sectionItems}
            allSections={sections.map((s) => s.section)}
            mutate={mutate}
          />
        ))}

        {owner && <NewSection listId={list.id} mutate={mutate} />}

        {owner && <SharePanel listId={list.id} />}

        {owner && (
          <Link className="btn btn--secondary btn--block" to={comparePath(list.id)}>
            Comparar mercados
          </Link>
        )}

        {owner && (
        <div className="card stack-sm">
          <p className="meta" data-testid="list-market">
            Onde vou comprar: <strong>{market ? market.name : 'sem mercado definido'}</strong>
          </p>
          <Checkbox
            checked={autoGroupOn}
            onChange={(e) => setAutoGroup(e.target.checked)}
            label="Agrupar automaticamente"
            description="Itens novos vão para a sublista do grupo (Limpeza, Padaria…), criada se faltar. Vale neste aparelho."
          />
          <Button variant="secondary" block aria-expanded={editingList} onClick={() => setEditingList((v) => !v)}>
            {editingList ? 'Fechar edição da lista' : 'Editar nome, limite e mercado'}
          </Button>
          {editingList && (
            <ListSettings
              list={list}
              onDone={(message) => {
                setEditingList(false);
                setStatus(message);
              }}
            />
          )}
        </div>
        )}

        {owner &&
          (!finalizing ? (
            <Button block onClick={() => setFinalizing(true)}>
              Finalizar compra
            </Button>
          ) : (
            <FinalizePanel content={content} onCancel={() => setFinalizing(false)} />
          ))}
        {bottom}
      </div>
      </RowContext.Provider>
      </PriceContext.Provider>
      </ModeContext.Provider>
    </PageLayout>
  );
}

/** Esconde os itens cuja exclusão ainda espera o "Desfazer" (modo do link). */
function withoutItems(content: ListContent, hidden: ReadonlySet<string>): ListContent {
  const keep = (i: ListItem) => !hidden.has(i.id);
  return {
    ...content,
    loose: content.loose.filter(keep),
    items: content.items.filter(keep),
    sections: content.sections.map((x) => ({ ...x, items: x.items.filter(keep) })),
  };
}

function SectionMeta({ items }: { items: ListItem[] }) {
  const sum = summarize(items);
  return (
    <p className="sublist__meta">
      <span>
        {sum.checkedCount} de {sum.itemCount} no carrinho
        {sum.unavailableCount > 0 && ` · ${sum.unavailableCount} em falta`}
      </span>
      <strong>{formatBRL(sum.estimateCents)}</strong>
    </p>
  );
}

/* ---------- adicionar item rápido ---------- */

function QuickAdd({
  listId,
  sections,
  status,
  onStatus,
  groupOps,
  onGrouped,
  notice,
}: {
  listId: string;
  sections: ListSection[];
  status: string;
  onStatus: (s: string) => void;
  /** "Adicionado em Limpeza · Trocar": logo abaixo do campo do nome (fica à vista no celular). */
  notice?: ReactNode;
  /** Grupos automáticos: põe os itens sem sublista na sublista do grupo. */
  groupOps: GroupOps;
  onGrouped: (placed: Placement[]) => void;
}) {
  const store = useListsStore();
  const [name, setName] = useState('');
  const [sectionId, setSectionId] = useState(NO_SECTION);
  const [quantity, setQuantity] = useState('1');
  // A unidade fica a última usada: agiliza listas longas do mesmo tipo.
  const [unit, setUnit] = useState<Unit>('un');
  const [error, setError] = useState<string | null>(null);
  const [quantityError, setQuantityError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const quantityErrorId = useId();
  const validSection = sections.some((s) => s.id === sectionId) ? sectionId : NO_SECTION;
  const { view } = useListsState();
  const listItems = useMemo(() => (view?.items ?? []).filter((i) => i.listId === listId), [view, listId]);
  // Parte 5: voz na mesma sublista escolhida aqui (D4).
  const voice = useVoice({ listId, sectionId: validSection || null, items: listItems, fieldRef: input, groupOps, onGrouped });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const clean = cleanName(name);
    const nameProblem = clean ? null : 'Digite o nome do item, por exemplo "Arroz".';
    const qtyProblem = quantityInputProblem(quantity, unit);
    setError(nameProblem);
    setQuantityError(qtyProblem);
    if (nameProblem || qtyProblem) {
      (nameProblem ? input : quantityInput).current?.focus();
      return;
    }
    const create: ListOp = {
      op: 'item.create',
      id: newId(),
      listId,
      sectionId: validSection || null,
      name: clean,
      quantity: parseQuantity(quantity),
      unit,
    };
    // Sublista escolhida aqui manda; "Sem sublista" deixa o grupo automático decidir.
    const grouped = validSection ? { ops: [create], placed: [] } : groupOps([create]);
    let result = store.mutate(grouped.ops);
    let placed = grouped.placed;
    if (!result.ok && grouped.placed.length) {
      // ex.: a lista já tem 30 sublistas — adiciona sem agrupar
      result = store.mutate([create]);
      placed = [];
    }
    if (!result.ok) {
      setError(result.message);
      return;
    }
    onGrouped(placed);
    setError(null);
    setName('');
    setQuantity('1');
    onStatus(`"${clean}" adicionado.`);
    input.current?.focus();
  };

  return (
    <>
    <form className="card stack-sm quick-add" onSubmit={onSubmit} noValidate aria-label="Novo item">
      <div className={voice.supported ? 'quick-add__name quick-add__name--voice' : 'quick-add__name'}>
      <ItemNameCombobox
        inputRef={input}
        label="Adicionar item"
        placeholder="Ex.: Arroz 5 kg"
        value={name}
        maxLength={ITEM_NAME_MAX * 2}
        onChange={setName}
        onChoose={(suggestion) => {
          setName(suggestion.name);
          setUnit(suggestion.unit); // a quantidade fica como está (D7)
          input.current?.focus();
        }}
        error={error}
      />
        <MicButton voice={voice} />
      </div>
      <VoiceHint voice={voice} />
      {notice}
      {sections.length > 0 && (
        <SelectField
          label="Em qual sublista"
          value={validSection}
          onChange={(e) => setSectionId(e.target.value)}
          options={[{ value: NO_SECTION, label: 'Sem sublista' }, ...sections.map((s) => ({ value: s.id, label: s.name }))]}
        />
      )}
      <div className="quick-add__row">
        <Field
          className={['quick-add__qty', quantityError ? 'field--invalid' : null].filter(Boolean).join(' ')}
          inputRef={quantityInput}
          label="Quantidade"
          inputMode="decimal"
          autoComplete="off"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          aria-invalid={quantityError ? true : undefined}
          aria-describedby={quantityError ? quantityErrorId : undefined}
        />
        <SelectField
          className="quick-add__unit"
          label="Unidade"
          value={unit}
          onChange={(e) => setUnit(e.target.value as Unit)}
          options={UNIT_OPTIONS}
        />
        <Button type="submit" className="quick-add__submit">
          Adicionar
        </Button>
      </div>
      {quantityError && (
        <span className="field__error" id={quantityErrorId}>
          <IconError width={18} height={18} />
          {quantityError}
        </span>
      )}
      <p className="meta form-status" role="status">
        {status}
      </p>
    </form>
    <VoicePanel voice={voice} />
    </>
  );
}

/* ---------- sublistas ---------- */

type Mutate = (ops: ListOp[], ok?: string) => boolean;

function SectionBlock({
  section,
  items,
  allSections,
  mutate,
}: {
  section: ListSection;
  items: ListItem[];
  allSections: ListSection[];
  mutate: Mutate;
}) {
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(section.name);
  const [error, setError] = useState<string | null>(null);
  const owner = useContext(ModeContext) === 'owner';
  const bodyId = `sub-${section.id}`;

  const onRename = (event: FormEvent) => {
    event.preventDefault();
    if (!cleanName(name)) {
      setError('Informe o nome da sublista.');
      return;
    }
    if (mutate([{ op: 'section.update', id: section.id, name: cleanName(name) }], 'Sublista renomeada.')) {
      setRenaming(false);
      setError(null);
    }
  };

  return (
    <section className="sublist" aria-label={`Sublista ${section.name}`}>
      <header className="sublist__header">
        <h2 className="sublist__title">
          <button type="button" className="sublist__toggle" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((v) => !v)}>
            <span aria-hidden="true" className="sublist__chevron">
              {open ? '▾' : '▸'}
            </span>
            <bdi>{section.name}</bdi>
          </button>
        </h2>
        <SectionMeta items={items} />
      </header>
      <div id={bodyId} hidden={!open}>
        {items.length === 0 && <p className="muted sublist__empty">Nenhum item nesta sublista.</p>}
        <ItemList items={items} sections={allSections} mutate={mutate} />
        {owner && (
        <div className="sublist__actions">
          {renaming ? (
            <form className="stack-sm" onSubmit={onRename} noValidate aria-label={`Renomear sublista ${section.name}`}>
              <Field label="Nome da sublista" value={name} maxLength={LIST_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={error} />
              <Button type="submit" block>
                Salvar nome
              </Button>
              <Button variant="ghost" block onClick={() => setRenaming(false)}>
                Cancelar
              </Button>
            </form>
          ) : (
            <div className="row">
              <Button variant="ghost" onClick={() => setRenaming(true)} aria-label={`Renomear sublista ${section.name}`}>
                Renomear
              </Button>
              <Button
                variant="ghost"
                className="btn--ghost-danger"
                aria-label={`Apagar sublista ${section.name}`}
                onClick={() => mutate([{ op: 'section.delete', id: section.id }], `Sublista "${isolate(section.name)}" e os itens dela foram para a lixeira.`)}
              >
                Apagar sublista
              </Button>
            </div>
          )}
        </div>
        )}
      </div>
    </section>
  );
}

function NewSection({ listId, mutate }: { listId: string; mutate: Mutate }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const clean = cleanName(name);
    if (!clean) {
      setError('Dê um nome para a sublista, por exemplo "Limpeza".');
      return;
    }
    if (mutate([{ op: 'section.create', id: newId(), listId, name: clean }], `Sublista "${clean}" criada.`)) {
      setName('');
      setError(null);
    }
  };
  return (
    <form className="card stack-sm" onSubmit={onSubmit} noValidate aria-label="Criar sublista">
      <Field label="Nova sublista" placeholder="Ex.: Limpeza" value={name} maxLength={LIST_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={error} />
      <Button type="submit" variant="secondary" block>
        Criar sublista
      </Button>
    </form>
  );
}

/* ---------- itens ---------- */

function ItemList({ items, sections, mutate }: { items: ListItem[]; sections: ListSection[]; mutate: Mutate }) {
  if (!items.length) return null;
  return (
    <ul className="sublist__items">
      {shoppingOrder(items).map((item) => (
        <ItemRow key={item.id} item={item} sections={sections} mutate={mutate} />
      ))}
    </ul>
  );
}

function describe(item: ListItem, last: LastPrice | null): string {
  const qty = `${formatQuantity(item.quantity)} ${UNIT_LABEL[item.unit]}`;
  if (item.priceCents !== null) return `${qty} × ${formatBRL(item.priceCents)}`;
  // D4: sem preço digitado, mostra (discreto) o último preço pago.
  return last ? `${qty} · sem preço · último ${formatUnitPrice(last.unitPriceCents, last.baseUnit)}` : `${qty} · sem preço`;
}

function ItemRow({ item, sections, mutate }: { item: ListItem; sections: ListSection[]; mutate: Mutate }) {
  const [editing, setEditing] = useState(false);
  const [askPick, setAskPick] = useState(false);
  const prices = useContext(PriceContext);
  const owner = useContext(ModeContext) === 'owner';
  const rows = useContext(RowContext);
  const missing = item.unavailable === true;
  const last = item.priceCents === null && !missing ? lastPriceFor(prices.index, item, prices.marketId) : null;
  const mark = owner ? shopperMark(item) : null;
  const checkId = useId();
  const actionsId = useId();
  const editButton = useRef<HTMLButtonElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const open = rows.openId === item.id;
  const setOpen = useCallback((next: boolean) => rows.setOpenId(next ? item.id : null), [rows, item.id]);
  // Ao marcar/desmarcar (ou "em falta"), o item muda de lugar: o foco continua na caixa (ou no "Mais ações").
  const keepFocus = useRef<'check' | 'more' | null>(null);
  useEffect(() => {
    const target = keepFocus.current;
    if (!target) return;
    keepFocus.current = null;
    (target === 'check' ? document.getElementById(checkId) : moreButton.current)?.focus();
  }, [item.checked, item.unavailable, checkId]);
  // "Mais ações" abriu as ações: o foco vai para a primeira.
  const focusActions = useRef(false);
  useEffect(() => {
    if (!open || !focusActions.current) return;
    focusActions.current = false;
    document.getElementById(actionsId)?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [open, actionsId]);

  const setChecked = (checked: boolean) => {
    keepFocus.current = 'check';
    const name = isolate(item.name);
    mutate(
      [{ op: 'item.update', id: item.id, checked }],
      checked ? `"${name}" marcado como pego; foi para o fim da lista.` : `"${name}" desmarcado; voltou para os itens a pegar.`,
    );
  };

  const fromKeyboard = () => actionsRef.current?.contains(document.activeElement) ?? false;

  const setUnavailable = (value: boolean) => {
    if (fromKeyboard()) keepFocus.current = 'more';
    setOpen(false);
    const name = isolate(item.name);
    mutate(
      [{ op: 'item.set_unavailable', id: item.id, value }],
      value ? `"${name}" marcado como não tem no mercado; foi para o fim da lista.` : `"${name}" voltou para os itens a pegar.`,
    );
  };

  const onDelete = () => {
    const keyboard = fromKeyboard();
    setOpen(false);
    rows.remove(item, keyboard);
  };

  const closeEditor = (priceSaved: boolean) => {
    setEditing(false);
    if (priceSaved && !item.checked) setAskPick(true); // "Marcar como pego?" só se ainda não pego
    else editButton.current?.focus();
  };

  return (
    <SwipeRow
      open={open}
      onOpenChange={setOpen}
      label={`Ações de ${item.name}`}
      actionsId={actionsId}
      actionsRef={actionsRef}
      extra={
        <>
        {editing && <ItemEditor item={item} sections={sections} mutate={mutate} onClose={closeEditor} />}
        {askPick && (
          <PickDialog
            name={item.name}
            onYes={() => {
              setAskPick(false);
              setChecked(true);
            }}
            onNo={() => {
              setAskPick(false);
              document.getElementById(checkId)?.focus();
            }}
          />
        )}
        </>
      }
      contentClassName={['item', item.checked ? 'item--picked' : null, missing ? 'item--missing' : null].filter(Boolean).join(' ')}
      actions={
        <>
          <button type="button" className="swipe-row__action swipe-row__action--missing" onClick={() => setUnavailable(!missing)}>
            {missing ? 'Tem sim' : 'Não tem no mercado'}
          </button>
          <button type="button" className="swipe-row__action swipe-row__action--delete" onClick={onDelete}>
            <span aria-hidden="true">🗑️ </span>Excluir
          </button>
        </>
      }
    >
      <Checkbox
        id={checkId}
        className="item__check"
        checked={item.checked}
        onChange={(e) => setChecked(e.target.checked)}
        label={
          <span className="item__name">
            <bdi>{item.name}</bdi>
            {missing && <span className="item__tag">Em falta</span>}
          </span>
        }
        description={
          <>
            {describe(item, last)}
            {missing && <span className="sr-only"> · não tem no mercado, fora do total</span>}
            {mark && (
              <span className="item__mark" data-testid="shopper-mark">
                {mark.by ? (
                  <>
                    alterado por <bdi>{mark.by}</bdi>
                  </>
                ) : (
                  'alterado pelo comprador'
                )}
              </span>
            )}
          </>
        }
      />
      <div className="item__side">
        <span className="item__price">{item.priceCents === null || missing ? '—' : formatBRL(lineCents(item.quantity, item.priceCents))}</span>
        <span className="item__buttons">
          <button
            ref={editButton}
            type="button"
            className="btn btn--ghost item__edit"
            aria-haspopup="dialog"
            aria-expanded={editing}
            aria-label={`Editar ${item.name}`}
            onClick={() => setEditing(true)}
          >
            Editar
          </button>
          <button
            ref={moreButton}
            data-swipe-return
            type="button"
            className="btn btn--ghost item__more"
            aria-expanded={open}
            aria-controls={actionsId}
            aria-label={`Mais ações para ${item.name}`}
            onClick={(event) => {
              // Toque com a linha aberta já fecha no SwipeRow; aqui chega o teclado (abre/fecha).
              event.stopPropagation();
              if (open) {
                setOpen(false);
                return;
              }
              focusActions.current = true;
              setOpen(true);
            }}
          >
            <span aria-hidden="true">⋯</span>
          </button>
        </span>
      </div>
    </SwipeRow>
  );
}

function ItemEditor({
  item,
  sections,
  mutate,
  onClose,
}: {
  item: ListItem;
  sections: ListSection[];
  mutate: Mutate;
  /** priceSaved: salvou um preço diferente do que tinha (pergunta "Marcar como pego?"). */
  onClose: (priceSaved: boolean) => void;
}) {
  const titleId = useId();
  const priceInput = useRef<HTMLInputElement>(null);
  // No mercado, o que se muda é o preço: o campo já abre com foco e o valor selecionado.
  useEffect(() => {
    priceInput.current?.focus();
    priceInput.current?.select();
  }, []);
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(formatQuantity(item.quantity));
  const [unit, setUnit] = useState<Unit>(item.unit);
  const [price, setPrice] = useState(priceInputValue(item.priceCents));
  const [sectionId, setSectionId] = useState(item.sectionId ?? NO_SECTION);
  const [errors, setErrors] = useState<{ name?: string; quantity?: string; price?: string }>({});
  const prices = useContext(PriceContext);
  // Com o nome e a unidade do editor (mudar kg → un muda o preço que se compara — D8).
  const last = lastPriceFor(prices.index, { name, unit }, prices.marketId);
  const use = last ? lastPriceUse(unit, parseQuantity(quantity), last.unitPriceCents) : null;
  // Aviso da troca de unidade feita por "Usar em kg/L" (QA-35), lido no aria-live da caixa.
  const [unitNotice, setUnitNotice] = useState<string | null>(null);

  const onUse = () => {
    if (!use) return;
    if (use.kind === 'fill') {
      setPrice(priceInputValue(use.priceCents));
    } else if (use.kind === 'convert') {
      const from = `${formatQuantity(parseQuantity(quantity))} ${UNIT_LABEL[unit]}`;
      const to = `${formatQuantity(use.quantity)} ${UNIT_LABEL[use.unit]}`;
      setUnit(use.unit);
      setQuantity(formatQuantity(use.quantity));
      setPrice(priceInputValue(use.priceCents));
      setUnitNotice(`Unidade trocada para ${UNIT_LABEL[use.unit]} (${from} = ${to}).`);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const q = parseQuantity(quantity);
    const p = parsePriceCents(price);
    const next: typeof errors = {};
    if (!cleanName(name)) next.name = 'Informe o nome do item.';
    next.quantity = quantityInputProblem(quantity, unit) ?? undefined;
    if (Number.isNaN(p) || (p !== null && p > PRICE_MAX_CENTS)) next.price = 'Digite o preço em reais, por exemplo 12,99 (ou deixe vazio).';
    setErrors(next);
    if (next.name || next.quantity || next.price) return;
    const ok = mutate(
      [{ op: 'item.update', id: item.id, name: cleanName(name), quantity: q, unit, priceCents: p, sectionId: sectionId || null }],
      'Item salvo.',
    );
    if (ok) onClose(p !== null && p !== item.priceCents);
  };

  return (
    <Sheet labelledBy={titleId} onClose={() => onClose(false)}>
    <form className="item__editor sheet__form" onSubmit={onSubmit} noValidate aria-label={`Editar o item ${item.name}`}>
      <div className="sheet__header">
        <h2 className="sheet__title" id={titleId}>
          Editar <bdi>{item.name}</bdi>
        </h2>
        <Button variant="ghost" className="sheet__close" aria-label={`Fechar ${item.name}`} onClick={() => onClose(false)}>
          Fechar
        </Button>
      </div>
      <div className="sheet__body stack-sm">
      <Field label="Nome" value={name} maxLength={ITEM_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={errors.name} />
      <div className="item__editor-row">
        <Field
          label="Quantidade"
          inputMode={DECIMAL_UNITS.has(unit) ? 'decimal' : 'numeric'}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          error={errors.quantity}
        />
        <SelectField
          label="Unidade"
          value={unit}
          onChange={(e) => {
            setUnit(e.target.value as Unit);
            setUnitNotice(null);
          }}
          options={UNIT_OPTIONS}
        />
      </div>
      <div className="price-row">
        <Field
          className="price-row__field"
          inputRef={priceInput}
          label="Preço por unidade (R$)"
          hint={DECIMAL_UNITS.has(unit) ? `Preço de 1 ${UNIT_LABEL[unit]}.` : undefined}
          inputMode="decimal"
          autoComplete="off"
          placeholder="Ex.: 12,99"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          error={errors.price}
        />
        <PriceMic itemName={item.name} onValue={setPrice} />
      </div>
      {last && use && <LastPriceBox last={last} use={use} notice={unitNotice} staleSince={prices.staleSince} onUse={onUse} />}
      {sections.length > 0 && (
        <SelectField
          label="Sublista"
          value={sectionId}
          onChange={(e) => setSectionId(e.target.value)}
          options={[{ value: NO_SECTION, label: 'Sem sublista' }, ...sections.map((s) => ({ value: s.id, label: s.name }))]}
        />
      )}
      </div>
      <div className="sheet__footer">
        <Button type="submit" block>
          Salvar item
        </Button>
        <Button
          variant="ghost"
          className="btn--ghost-danger"
          block
          onClick={() => mutate([{ op: 'item.delete', id: item.id }], `"${isolate(item.name)}" foi para a lixeira.`)}
        >
          Apagar item
        </Button>
      </div>
    </form>
    </Sheet>
  );
}

/**
 * D3/D4: "Último: R$ 8,99 / kg · Mercado X · 12/12" + "Usar" (nunca preenche sozinho).
 * QA-35: em g/ml, se o preço não cabe exato em centavos por g/ml, o botão vira "Usar em kg/L"
 * (troca a unidade e converte a quantidade) ou some, ficando só a dica.
 */
function LastPriceBox({
  last,
  use,
  notice,
  staleSince,
  onUse,
}: {
  last: LastPrice;
  use: LastPriceUse;
  notice: string | null;
  staleSince: string | null;
  onUse: () => void;
}) {
  const where = last.marketName ?? 'sem mercado';
  const shown = formatUnitPrice(last.unitPriceCents, last.baseUnit);
  return (
    <div className="last-price" role="group" aria-label="Último preço pago">
      <div>
        <p>
          Último: <strong>{formatUnitPrice(last.unitPriceCents, last.baseUnit)}</strong> · <bdi>{where}</bdi> · {formatDayMonth(last.boughtAt)}
        </p>
        <p className="meta">
          {last.sameMarket ? 'No mercado desta lista.' : 'Em qualquer mercado.'}
          {staleSince ? ` Preços de ${formatDayMonth(staleSince)}.` : ''}
        </p>
        {use.kind === 'hint' && <p className="meta">Para usar este preço, troque a unidade para {UNIT_LABEL[use.unit]}.</p>}
        <p className="meta last-price__notice" role="status" aria-live="polite">
          {notice}
        </p>
      </div>
      {use.kind === 'fill' && (
        <Button variant="secondary" onClick={onUse} aria-label={`Usar o último preço, ${shown}`}>
          Usar
        </Button>
      )}
      {use.kind === 'convert' && (
        <Button variant="secondary" onClick={onUse} aria-label={`Usar o último preço em ${UNIT_LABEL[use.unit]}, ${shown}`}>
          Usar em {UNIT_LABEL[use.unit]}
        </Button>
      )}
    </div>
  );
}

/* ---------- finalizar compra ---------- */

function FinalizePanel({ content, onCancel }: { content: ListContent; onCancel: () => void }) {
  const store = useListsStore();
  const { online } = useListsState();
  const { navigate } = useRouter();
  const [reuse, setReuse] = useState(true);
  const { view } = useListsState();
  const markets = view ? sortedMarkets(view) : [];
  const listMarket = view ? marketById(view, content.list.marketId) : null;
  const [marketId, setMarketId] = useState(listMarket?.id ?? NO_MARKET);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checked = content.items.filter((i) => i.checked);
  const offline = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);

  const onConfirm = async () => {
    setBusy(true);
    setError(null);
    // D2: confirma ou troca o mercado (só nesta compra; a lista continua com o dela).
    const chosen = markets.some((m) => m.id === marketId) ? marketId : null;
    const result = await store.finalize(content.list.id, reuse, chosen);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    navigate(purchasePath(result.purchaseId));
  };

  return (
    <section className="card stack-sm" aria-labelledby="finalizar">
      <h2 className="card__title" id="finalizar">
        Finalizar compra
      </h2>
      {checked.length === 0 ? (
        <>
          <Alert variant="warning">
            <p>Marque pelo menos 1 item que você já pegou antes de finalizar a compra.</p>
          </Alert>
          <Button variant="ghost" block onClick={onCancel}>
            Voltar
          </Button>
        </>
      ) : (
        <>
          <p>
            {checked.length === 1 ? '1 item marcado' : `${checked.length} itens marcados`}, total{' '}
            <strong>{formatBRL(cartTotal(checked))}</strong>. A compra fica guardada no histórico.
          </p>
          {offline && (
            <Alert variant="warning" title="Sem internet">
              <p>Para finalizar a compra é preciso estar com internet.</p>
            </Alert>
          )}
          <SelectField
            label="Mercado desta compra"
            value={markets.some((m) => m.id === marketId) ? marketId : NO_MARKET}
            onChange={(e) => setMarketId(e.target.value)}
            options={[{ value: NO_MARKET, label: 'Sem mercado' }, ...markets.map((m) => ({ value: m.id, label: m.name }))]}
          />
          <p className="meta">Os preços dos itens marcados ficam guardados com esse mercado, para comparar depois.</p>
          <fieldset className="choice">
            <legend className="field__label">E depois, o que fazer com a lista?</legend>
            <div className="choice__item">
              <label className="choice__option">
                <input type="radio" name="finalize-mode" checked={reuse} onChange={() => setReuse(true)} aria-describedby="fin-reuse" />
                Reaproveitar a lista
              </label>
              <p className="checkbox__desc" id="fin-reuse">
                Os itens ficam, desmarcados e sem preço, para a próxima compra.
              </p>
            </div>
            <div className="choice__item">
              <label className="choice__option">
                <input type="radio" name="finalize-mode" checked={!reuse} onChange={() => setReuse(false)} aria-describedby="fin-close" />
                Encerrar a lista
              </label>
              <p className="checkbox__desc" id="fin-close">
                A lista é apagada de vez (não vai para a lixeira). A compra continua no histórico.
              </p>
            </div>
          </fieldset>
          {error && (
            <Alert variant="error">
              <p>{error}</p>
            </Alert>
          )}
          {reuse ? (
            <Button block loading={busy} disabled={offline} onClick={() => void onConfirm()}>
              Confirmar e finalizar
            </Button>
          ) : (
            <ConfirmBox
              text={`A lista "${isolate(content.list.name)}" será apagada de vez depois de finalizar.`}
              yes="Finalizar e encerrar a lista"
              busy={busy}
              onYes={() => (offline ? setError('Para finalizar a compra é preciso estar com internet.') : void onConfirm())}
              onCancel={onCancel}
            />
          )}
          {reuse && (
            <Button variant="ghost" block onClick={onCancel}>
              Cancelar
            </Button>
          )}
        </>
      )}
    </section>
  );
}
