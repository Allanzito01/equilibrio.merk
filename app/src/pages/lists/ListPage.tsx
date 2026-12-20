import { useId, useRef, useState, type FormEvent } from 'react';
import { Alert } from '../../components/Alert';
import { Button } from '../../components/Button';
import { Checkbox } from '../../components/Checkbox';
import { ConfirmBox } from '../../components/ConfirmBox';
import { Field } from '../../components/Field';
import { Header } from '../../components/Header';
import { IconError } from '../../components/Icon';
import { SyncStatus } from '../../components/lists/SyncStatus';
import { PageLayout } from '../../components/PageLayout';
import { SelectField } from '../../components/SelectField';
import { TotalFooter } from '../../components/TotalFooter';
import { PATHS, purchasePath } from '../../lib/access';
import { UNITS, type ListItem, type ListOp, type ListSection, type Unit } from '../../lib/api-types';
import { formatBRL } from '../../lib/format';
import { useListsState, useListsStore } from '../../lib/lists/context';
import {
  cartTotal,
  DECIMAL_UNITS,
  estimateTotal,
  formatQuantity,
  lineCents,
  parsePriceCents,
  parseQuantity,
  PRICE_MAX_CENTS,
  priceInputValue,
  quantityInputProblem,
  UNIT_LABEL,
} from '../../lib/lists/money';
import { cleanName, ITEM_NAME_MAX, LIST_NAME_MAX } from '../../lib/lists/ops';
import { listContent, summarize, type ListContent } from '../../lib/lists/selectors';
import { newId } from '../../lib/lists/store';
import { useRouter, useSearchParam } from '../../lib/navigation';
import { Link } from '../../lib/router';
import { ListSettings } from './ListSettings';

const NO_SECTION = '';
const UNIT_OPTIONS = UNITS.map((u) => ({ value: u, label: UNIT_LABEL[u] }));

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

function ListScreen({ content }: { content: ListContent }) {
  const { list, sections, loose, items } = content;
  const store = useListsStore();
  const [status, setStatus] = useState('');
  const [editingList, setEditingList] = useState(false);
  const [finalizing, setFinalizing] = useState(false);

  const mutate = (ops: ListOp[], ok?: string) => {
    const result = store.mutate(ops);
    setStatus(result.ok ? (ok ?? '') : result.message);
    return result.ok;
  };

  return (
    <PageLayout
      header={<Header title={list.name} backTo={PATHS.home} />}
      dock={
        <TotalFooter
          totalLabel="No carrinho"
          totalCents={cartTotal(items)}
          limitCents={list.limitCents}
          estimateCents={estimateTotal(items)}
        />
      }
    >
      <div className="stack">
        <SyncStatus />
        <QuickAdd listId={list.id} sections={sections.map((s) => s.section)} status={status} onStatus={setStatus} />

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

        <NewSection listId={list.id} mutate={mutate} />

        <div className="card stack-sm">
          <Button variant="secondary" block aria-expanded={editingList} onClick={() => setEditingList((v) => !v)}>
            {editingList ? 'Fechar edição da lista' : 'Editar nome e limite'}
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

        {!finalizing ? (
          <Button block onClick={() => setFinalizing(true)}>
            Finalizar compra
          </Button>
        ) : (
          <FinalizePanel content={content} onCancel={() => setFinalizing(false)} />
        )}
      </div>
    </PageLayout>
  );
}

function SectionMeta({ items }: { items: ListItem[] }) {
  const sum = summarize(items);
  return (
    <p className="sublist__meta">
      <span>
        {sum.checkedCount} de {sum.itemCount} no carrinho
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
}: {
  listId: string;
  sections: ListSection[];
  status: string;
  onStatus: (s: string) => void;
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
    const result = store.mutate([
      {
        op: 'item.create',
        id: newId(),
        listId,
        sectionId: validSection || null,
        name: clean,
        quantity: parseQuantity(quantity),
        unit,
      },
    ]);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError(null);
    setName('');
    setQuantity('1');
    onStatus(`"${clean}" adicionado.`);
    input.current?.focus();
  };

  return (
    <form className="card stack-sm quick-add" onSubmit={onSubmit} noValidate aria-label="Novo item">
      <Field
        inputRef={input}
        label="Adicionar item"
        placeholder="Ex.: Arroz 5 kg"
        value={name}
        maxLength={ITEM_NAME_MAX * 2}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
        error={error}
      />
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
            {section.name}
          </button>
        </h2>
        <SectionMeta items={items} />
      </header>
      <div id={bodyId} hidden={!open}>
        {items.length === 0 && <p className="muted sublist__empty">Nenhum item nesta sublista.</p>}
        <ItemList items={items} sections={allSections} mutate={mutate} />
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
                onClick={() => mutate([{ op: 'section.delete', id: section.id }], `Sublista "${section.name}" e os itens dela foram para a lixeira.`)}
              >
                Apagar sublista
              </Button>
            </div>
          )}
        </div>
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
      {items.map((item) => (
        <ItemRow key={item.id} item={item} sections={sections} mutate={mutate} />
      ))}
    </ul>
  );
}

function describe(item: ListItem): string {
  const qty = `${formatQuantity(item.quantity)} ${UNIT_LABEL[item.unit]}`;
  return item.priceCents === null ? `${qty} · sem preço` : `${qty} × ${formatBRL(item.priceCents)}`;
}

function ItemRow({ item, sections, mutate }: { item: ListItem; sections: ListSection[]; mutate: Mutate }) {
  const [editing, setEditing] = useState(false);
  return (
    <li className={item.checked ? 'item item--picked' : 'item'}>
      <Checkbox
        className="item__check"
        checked={item.checked}
        onChange={(e) => mutate([{ op: 'item.update', id: item.id, checked: e.target.checked }])}
        label={<span className="item__name">{item.name}</span>}
        description={describe(item)}
      />
      <div className="item__side">
        <span className="item__price">{item.priceCents === null ? '—' : formatBRL(lineCents(item.quantity, item.priceCents))}</span>
        <Button
          variant="ghost"
          className="item__edit"
          aria-expanded={editing}
          aria-label={`${editing ? 'Fechar' : 'Editar'} ${item.name}`}
          onClick={() => setEditing((v) => !v)}
        >
          {editing ? 'Fechar' : 'Editar'}
        </Button>
      </div>
      {editing && <ItemEditor item={item} sections={sections} mutate={mutate} onClose={() => setEditing(false)} />}
    </li>
  );
}

function ItemEditor({ item, sections, mutate, onClose }: { item: ListItem; sections: ListSection[]; mutate: Mutate; onClose: () => void }) {
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(formatQuantity(item.quantity));
  const [unit, setUnit] = useState<Unit>(item.unit);
  const [price, setPrice] = useState(priceInputValue(item.priceCents));
  const [sectionId, setSectionId] = useState(item.sectionId ?? NO_SECTION);
  const [errors, setErrors] = useState<{ name?: string; quantity?: string; price?: string }>({});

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
    if (ok) onClose();
  };

  return (
    <form className="item__editor stack-sm" onSubmit={onSubmit} noValidate aria-label={`Editar o item ${item.name}`}>
      <Field label="Nome" value={name} maxLength={ITEM_NAME_MAX * 2} onChange={(e) => setName(e.target.value)} error={errors.name} />
      <div className="item__editor-row">
        <Field
          label="Quantidade"
          inputMode={DECIMAL_UNITS.has(unit) ? 'decimal' : 'numeric'}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          error={errors.quantity}
        />
        <SelectField label="Unidade" value={unit} onChange={(e) => setUnit(e.target.value as Unit)} options={UNIT_OPTIONS} />
      </div>
      <Field
        label="Preço por unidade (R$)"
        hint={DECIMAL_UNITS.has(unit) ? `Preço de 1 ${UNIT_LABEL[unit]}.` : undefined}
        inputMode="decimal"
        placeholder="Ex.: 12,99"
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        error={errors.price}
      />
      {sections.length > 0 && (
        <SelectField
          label="Sublista"
          value={sectionId}
          onChange={(e) => setSectionId(e.target.value)}
          options={[{ value: NO_SECTION, label: 'Sem sublista' }, ...sections.map((s) => ({ value: s.id, label: s.name }))]}
        />
      )}
      <Button type="submit" block>
        Salvar item
      </Button>
      <Button
        variant="ghost"
        className="btn--ghost-danger"
        block
        onClick={() => mutate([{ op: 'item.delete', id: item.id }], `"${item.name}" foi para a lixeira.`)}
      >
        Apagar item
      </Button>
    </form>
  );
}

/* ---------- finalizar compra ---------- */

function FinalizePanel({ content, onCancel }: { content: ListContent; onCancel: () => void }) {
  const store = useListsStore();
  const { online } = useListsState();
  const { navigate } = useRouter();
  const [reuse, setReuse] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const checked = content.items.filter((i) => i.checked);
  const offline = !online || (typeof navigator !== 'undefined' && navigator.onLine === false);

  const onConfirm = async () => {
    setBusy(true);
    setError(null);
    const result = await store.finalize(content.list.id, reuse);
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
              text={`A lista "${content.list.name}" será apagada de vez depois de finalizar.`}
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
