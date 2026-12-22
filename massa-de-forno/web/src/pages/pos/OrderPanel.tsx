import { useEffect, useRef, useState } from "react";
import { Bike, ChefHat, MessageSquare, ShoppingBag, Trash2, UserRound, UtensilsCrossed, X } from "lucide-react";
import { api } from "../../api/client";
import type { Customer, OrderType, RestaurantTable } from "../../api/types";
import { money } from "../../lib/format";
import { choicesLabel, lineTotal, MAX_LINE_QUANTITY, unitPrice, type CartLine } from "./cart";

/** Tamanhos máximos dos textos: os mesmos da API (ORDER_LIMITS em orders.service.ts). */
export const ORDER_TEXT_LIMITS = { customerName: 80, customerPhone: 20, deliveryAddress: 303, orderNotes: 300, itemNotes: 200 };
/** Busca no cadastro de clientes: a API exige ao menos 3 letras ou números para garçom/caixa. */
const MIN_CUSTOMER_SEARCH = 3;
/** Mesmo limite da API (CUSTOMER_LIMITS.notes). */
const CUSTOMER_NOTES_MAX = 300;
import { Stepper } from "./Stepper";
import { CUSTOMER_NOTES_HINT } from "../../lib/validation";

/** Taxa de serviço padrão da conta da mesa (a conta pode mudar; o valor final sai na conta). */
export const DEFAULT_SERVICE_FEE = 10;

export interface OrderForm {
  type: OrderType;
  tableId: number | null;
  customerId: number | null;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  deliveryFee: string;
  notes: string;
}

export const emptyForm = (type: OrderType = "mesa"): OrderForm => ({
  type,
  tableId: null,
  customerId: null,
  customerName: "",
  customerPhone: "",
  deliveryAddress: "",
  deliveryFee: "",
  notes: "",
});

const TYPES: { value: OrderType; label: string; icon: typeof UtensilsCrossed }[] = [
  { value: "mesa", label: "Mesa", icon: UtensilsCrossed },
  { value: "balcao", label: "Balcão", icon: ShoppingBag },
  { value: "delivery", label: "Delivery", icon: Bike },
];

export function OrderPanel(props: {
  form: OrderForm;
  setForm: (f: (prev: OrderForm) => OrderForm) => void;
  cart: CartLine[];
  tables: RestaurantTable[];
  deliveryFeeCents: number | null;
  onQuantity: (key: string, n: number) => void;
  onNotes: (key: string, notes: string) => void;
  onClear: () => void;
  /** Cria o pedido e já manda para a cozinha. */
  onSubmit: () => void;
  sending: boolean;
  error: string | null;
  onClose?: () => void;
}) {
  const { form, setForm, cart } = props;
  const set = (patch: Partial<OrderForm>) => setForm((f) => ({ ...f, ...patch }));
  const [editingNote, setEditingNote] = useState<string | null>(null);

  const subtotal = cart.reduce((s, l) => s + lineTotal(l), 0);
  const service = form.type === "mesa" ? Math.round((subtotal * DEFAULT_SERVICE_FEE) / 100) : 0;
  const delivery = form.type === "delivery" ? (props.deliveryFeeCents ?? 0) : 0;
  const total = subtotal + service + delivery;
  const count = cart.reduce((s, l) => s + l.quantity, 0);

  const missing =
    cart.length === 0
      ? "Adicione itens do cardápio"
      : form.type === "mesa" &&
          !props.tables.some((t) => t.id === form.tableId && t.status !== "inativa")
        ? "Escolha a mesa"
        : form.type === "delivery" && (!form.customerPhone.trim() || !form.deliveryAddress.trim())
          ? "Delivery precisa de telefone e endereço"
          : form.type === "delivery" && props.deliveryFeeCents === null
            ? "Taxa de entrega inválida"
            : null;

  const selectedTable = props.tables.find((t) => t.id === form.tableId);

  return (
    <aside className="card pos-panel" aria-label="Pedido">
      <header className="pos-panel__head">
        <h2>Novo pedido</h2>
        {cart.length > 0 && (
          <button type="button" className="btn btn--small btn--ghost" onClick={props.onClear}>
            <Trash2 size={14} aria-hidden /> Limpar
          </button>
        )}
        {props.onClose && (
          <button type="button" className="icon-btn icon-btn--ghost pos-panel__close" onClick={props.onClose} aria-label="Fechar pedido">
            <X size={18} />
          </button>
        )}
      </header>

      <div className="pos-panel__body">
        <div className="segmented" role="radiogroup" aria-label="Tipo do pedido">
          {TYPES.map(({ value, label, icon: Icon }) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={form.type === value}
              className="segmented__btn"
              onClick={() => set({ type: value, tableId: value === "mesa" ? form.tableId : null })}
            >
              <Icon size={16} aria-hidden /> {label}
            </button>
          ))}
        </div>

        {form.type === "mesa" && (
          <section className="pos-section">
            <h3>Mesa</h3>
            <div className="table-picker" role="radiogroup" aria-label="Mesa">
              {props.tables
                .filter((t) => t.status !== "inativa")
                .map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="radio"
                    aria-checked={form.tableId === t.id}
                    className={`table-pick table-pick--${t.status}`}
                    onClick={() => set({ tableId: t.id })}
                    title={`Mesa ${t.number} · ${t.status}`}
                  >
                    {t.number}
                  </button>
                ))}
            </div>
            <p className="muted small">
              {selectedTable
                ? selectedTable.status === "ocupada"
                  ? `Mesa ${selectedTable.number} já está em atendimento: o pedido entra na conta dela.`
                  : `Mesa ${selectedTable.number} ${selectedTable.status}: a conta abre com este pedido.`
                : "Verde = livre · laranja = ocupada · marrom = reservada."}
            </p>
          </section>
        )}

        <section className="pos-section">
          <h3>Cliente {form.type !== "delivery" && <span className="muted">(opcional)</span>}</h3>
          <CustomerField form={form} set={set} />
          {form.type === "delivery" && (
            <>
              <label className="field">
                <span>Telefone</span>
                <input
                  inputMode="tel"
                  autoComplete="tel"
                  value={form.customerPhone}
                  maxLength={ORDER_TEXT_LIMITS.customerPhone}
                  onChange={(e) => set({ customerPhone: e.target.value })}
                  placeholder="(11) 99999-0000"
                />
              </label>
              <label className="field">
                <span>Endereço de entrega</span>
                <input
                  autoComplete="street-address"
                  value={form.deliveryAddress}
                  maxLength={ORDER_TEXT_LIMITS.deliveryAddress}
                  onChange={(e) => set({ deliveryAddress: e.target.value })}
                  placeholder="Rua, número, complemento"
                />
              </label>
              <label className="field">
                <span>Taxa de entrega (R$)</span>
                <input
                  inputMode="decimal"
                  value={form.deliveryFee}
                  onChange={(e) => set({ deliveryFee: e.target.value })}
                  placeholder="0,00"
                  aria-invalid={props.deliveryFeeCents === null}
                />
              </label>
            </>
          )}
          <label className="field">
            <span>Observação do pedido</span>
            <input
              value={form.notes}
              maxLength={ORDER_TEXT_LIMITS.orderNotes}
              onChange={(e) => set({ notes: e.target.value })}
              placeholder={form.type === "delivery" ? "ex.: troco para R$ 100" : "ex.: aniversário, trazer junto"}
            />
          </label>
        </section>

        <section className="pos-section">
          <h3>
            Itens <span className="muted">({count})</span>
          </h3>
          {cart.length === 0 ? (
            <p className="empty empty--small">Toque nos pratos do cardápio para adicionar.</p>
          ) : (
            <ul className="cart">
              {cart.map((l) => (
                <li key={l.key} className="cart__line">
                  <div className="cart__top">
                    <span className="row__main">
                      <strong>{l.product.name}</strong>
                      {l.choices.length > 0 && <small>{choicesLabel(l)}</small>}
                      <small>
                        {money(unitPrice(l))} cada
                        {l.notes && <em className="cart__note"> · “{l.notes}”</em>}
                      </small>
                    </span>
                    <strong className="cart__price">{money(lineTotal(l))}</strong>
                  </div>
                  <div className="cart__actions">
                    <button
                      type="button"
                      className="btn btn--small btn--ghost"
                      onClick={() => setEditingNote(editingNote === l.key ? null : l.key)}
                    >
                      <MessageSquare size={14} aria-hidden /> {l.notes ? "Editar obs." : "Obs."}
                    </button>
                    <Stepper
                      small
                      value={l.quantity}
                      label={l.product.name}
                      canAdd={l.quantity < MAX_LINE_QUANTITY}
                      onChange={(n) => props.onQuantity(l.key, n)}
                    />
                  </div>
                  {editingNote === l.key && (
                    <NoteEditor
                      initial={l.notes}
                      onSave={(n) => {
                        props.onNotes(l.key, n);
                        setEditingNote(null);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <footer className="pos-panel__foot">
        <dl className="totals">
          <div>
            <dt>Subtotal</dt>
            <dd>{money(subtotal)}</dd>
          </div>
          {form.type === "mesa" && (
            <div>
              <dt>Taxa de serviço ({DEFAULT_SERVICE_FEE}%)</dt>
              <dd>{money(service)}</dd>
            </div>
          )}
          {form.type === "delivery" && (
            <div>
              <dt>Entrega</dt>
              <dd>{money(delivery)}</dd>
            </div>
          )}
          <div className="totals__total">
            <dt>Total</dt>
            <dd>{money(total)}</dd>
          </div>
        </dl>
        {form.type === "mesa" && (
          <p className="muted small">A taxa de serviço é cobrada na conta da mesa, ao pagar.</p>
        )}
        {props.error && (
          <p className="alert" role="alert">
            {props.error}
          </p>
        )}
        <div className="pos-panel__buttons">
          <button
            type="button"
            className="btn btn--primary"
            disabled={!!missing || props.sending}
            onClick={props.onSubmit}
          >
            <ChefHat size={18} aria-hidden />
            {props.sending ? "Enviando…" : missing ?? "Enviar para a cozinha"}
          </button>
        </div>
      </footer>
    </aside>
  );
}

function NoteEditor({ initial, onSave }: { initial: string; onSave: (n: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <form
      className="cart__note-editor"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(value);
      }}
    >
      <input
        autoFocus
        value={value}
        maxLength={ORDER_TEXT_LIMITS.itemNotes}
        onChange={(e) => setValue(e.target.value)}
        placeholder="ex.: sem cebola, bem passado"
        aria-label="Observação do item"
      />
      <button className="btn btn--small btn--primary">OK</button>
    </form>
  );
}

/** Nome do cliente com busca no cadastro (preenche telefone e endereço). */
function CustomerField({ form, set }: { form: OrderForm; set: (p: Partial<OrderForm>) => void }) {
  const [results, setResults] = useState<Customer[]>([]);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Cliente escolhido do cadastro (para mostrar e editar as observações dele).
  const [picked, setPicked] = useState<Customer | null>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(timer.current);
    const q = form.customerName.trim();
    // Mesma regra da API: contam só letras e números (telefone busca com 8+ dígitos).
    if (form.customerId || q.replace(/[^\p{L}\p{N}]/gu, "").length < MIN_CUSTOMER_SEARCH) {
      setResults([]);
      setSearchError(null);
      return;
    }
    timer.current = window.setTimeout(() => {
      api<Customer[]>("/customers", { query: { q } })
        .then((r) => {
          setResults(r.slice(0, 6));
          setSearchError(null);
        })
        .catch((err: unknown) => {
          // Ex.: limite de buscas (429). Avisar, para ninguém cadastrar o cliente de novo.
          setResults([]);
          setSearchError(err instanceof Error ? err.message : "Não foi possível buscar clientes.");
        });
    }, 250);
    return () => window.clearTimeout(timer.current);
  }, [form.customerName, form.customerId]);

  function pick(c: Customer) {
    set({
      customerId: c.id,
      customerName: c.name,
      customerPhone: c.phone ?? "",
      deliveryAddress: [c.address, c.addressNotes].filter(Boolean).join(" - "),
    });
    setPicked(c);
    setOpen(false);
  }

  return (
    <div className="combobox">
      <label className="field">
        <span className="sr-only">Nome do cliente</span>
        <span className="field__group">
          <UserRound size={16} aria-hidden className="muted" />
          <input
            value={form.customerName}
            maxLength={ORDER_TEXT_LIMITS.customerName}
            onChange={(e) => {
              // Mexeu no nome de um cliente escolhido do cadastro: é outro cliente, então
              // telefone e endereço dele não valem mais.
              set(
                form.customerId
                  ? { customerName: e.target.value, customerId: null, customerPhone: "", deliveryAddress: "" }
                  : { customerName: e.target.value },
              );
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Nome ou telefone com DDD (busca no cadastro)"
            role="combobox"
            aria-expanded={open && results.length > 0}
            aria-autocomplete="list"
          />
          {form.customerId && <span className="chip chip--ok">cadastrado</span>}
        </span>
      </label>
      {searchError && (
        <small className="muted" role="alert">
          Busca de clientes indisponível: {searchError}
        </small>
      )}
      {form.customerId && picked?.id === form.customerId && <CustomerNotes customer={picked} onSaved={setPicked} />}
      {open && results.length > 0 && (
        <ul className="combobox__list" role="listbox">
          {results.map((c) => (
            <li key={c.id} role="option" aria-selected={false}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(c)}>
                <strong>{c.name}</strong>
                <small className="muted">{[c.phone, c.address].filter(Boolean).join(" · ") || "sem contato"}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Observações do cliente escolhido (ex.: "prefere sem cebola"). Garçom e caixa editam só
 * isto do cadastro; e-mail e aniversário ficam com a gestão (regra da API).
 */
function CustomerNotes({ customer, onSaved }: { customer: Customer; onSaved: (c: Customer) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(customer.notes ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const notes = value.trim() || null;
      const saved = await api<Customer>(`/customers/${customer.id}`, { method: "PATCH", body: { notes } });
      onSaved(saved);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Não foi possível salvar");
    } finally {
      setBusy(false);
    }
  };

  if (!editing) {
    return (
      <div className="customer-notes">
        <small>
          <strong>Obs. do cliente:</strong> {customer.notes || <span className="muted">nenhuma</span>}
        </small>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          onClick={() => {
            setValue(customer.notes ?? "");
            setEditing(true);
          }}
        >
          {customer.notes ? "Editar" : "Adicionar"}
        </button>
      </div>
    );
  }
  return (
    <div className="customer-notes customer-notes--edit">
      <input
        autoFocus
        value={value}
        maxLength={CUSTOMER_NOTES_MAX}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (!busy) void save();
          }
        }}
        placeholder="ex.: prefere sem cebola"
        aria-label="Observações do cliente"
      />
      <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => void save()}>
        Salvar
      </button>
      <button type="button" className="btn btn--small btn--ghost" disabled={busy} onClick={() => setEditing(false)}>
        Cancelar
      </button>
      <small className="muted customer-notes__hint">{CUSTOMER_NOTES_HINT}</small>
      {error && (
        <small className="field__error" role="alert">
          {error}
        </small>
      )}
    </div>
  );
}
