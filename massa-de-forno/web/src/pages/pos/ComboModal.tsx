import { useState } from "react";
import { Check } from "lucide-react";
import type { Product } from "../../api/types";
import { Modal } from "../../components/Modal";
import { money } from "../../lib/format";
import { unitPrice, type Choice } from "./cart";
import { Stepper } from "./Stepper";

/**
 * Escolhas de um combo: em cada grupo, exatamente `chooseQuantity` opções
 * (a mesma opção pode repetir quando o grupo pede mais de uma).
 */
export function ComboModal(props: {
  product: Product;
  onClose: () => void;
  onAdd: (quantity: number, choices: Choice[], notes: string) => void;
  /** Quantidade máxima deste combo (pedido pelo QR tem limite). */
  maxQuantity?: number;
  /** Tamanho máximo da observação (pedido pelo QR: 140, como a API). */
  notesMaxLength?: number;
}) {
  const { product } = props;
  // grupo → produto → quantas vezes foi escolhido
  const [picked, setPicked] = useState<Record<number, Record<number, number>>>({});
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState("");

  const countIn = (groupId: number) => Object.values(picked[groupId] ?? {}).reduce((s, n) => s + n, 0);
  const choices: Choice[] = product.comboGroups.flatMap((g) =>
    Object.entries(picked[g.id] ?? {}).flatMap(([pid, n]) =>
      Array.from({ length: n }, () => ({ groupId: g.id, productId: Number(pid) })),
    ),
  );
  const complete = product.comboGroups.every((g) => countIn(g.id) === g.chooseQuantity);
  const price = unitPrice({ product, choices });

  function pickOne(groupId: number, productId: number) {
    setPicked((p) => ({ ...p, [groupId]: { [productId]: 1 } }));
  }

  function change(groupId: number, productId: number, n: number, max: number) {
    setPicked((p) => {
      const group = { ...(p[groupId] ?? {}) };
      const others = Object.entries(group).reduce((s, [k, v]) => (Number(k) === productId ? s : s + v), 0);
      group[productId] = Math.max(0, Math.min(n, max - others));
      return { ...p, [groupId]: group };
    });
  }

  return (
    <Modal title={product.name} onClose={props.onClose}>
      <div className="form">
        {product.description && <p className="muted">{product.description}</p>}
        {product.comboGroups.map((g) => {
          const done = countIn(g.id) === g.chooseQuantity;
          return (
            <fieldset key={g.id} className="combo-group">
              <legend>
                {g.name}
                <span className={`chip ${done ? "chip--ok" : ""}`}>
                  {done && <Check size={12} aria-hidden />} escolha {g.chooseQuantity}
                </span>
              </legend>
              <div className="combo-options">
                {g.options.map((o) => {
                  const n = picked[g.id]?.[o.productId] ?? 0;
                  const extra = o.extraPriceCents ? `+ ${money(o.extraPriceCents)}` : "sem acréscimo";
                  return g.chooseQuantity === 1 ? (
                    <label key={o.productId} className={`role-option ${n ? "role-option--on" : ""}`}>
                      <input
                        type="radio"
                        name={`g${g.id}`}
                        checked={n > 0}
                        onChange={() => pickOne(g.id, o.productId)}
                      />
                      <strong>{o.productName}</strong>
                      <small>{extra}</small>
                    </label>
                  ) : (
                    <div key={o.productId} className={`role-option role-option--row ${n ? "role-option--on" : ""}`}>
                      <span>
                        <strong>{o.productName}</strong>
                        <small>{extra}</small>
                      </span>
                      <Stepper
                        value={n}
                        label={o.productName}
                        onChange={(v) => change(g.id, o.productId, v, g.chooseQuantity)}
                        canAdd={countIn(g.id) < g.chooseQuantity}
                      />
                    </div>
                  );
                })}
              </div>
            </fieldset>
          );
        })}
        <label className="field">
          <span>Observação (opcional)</span>
          <input value={notes} maxLength={props.notesMaxLength} onChange={(e) => setNotes(e.target.value)} placeholder="ex.: sem cebola" />
        </label>
        <div className="combo-foot">
          <Stepper
            value={quantity}
            min={1}
            label="Quantidade"
            canAdd={props.maxQuantity === undefined || quantity < props.maxQuantity}
            onChange={(n) => setQuantity(Math.min(n, props.maxQuantity ?? n))}
          />
          <button
            type="button"
            className="btn btn--primary"
            disabled={!complete}
            onClick={() => props.onAdd(quantity, choices, notes)}
          >
            {complete ? `Adicionar · ${money(price * quantity)}` : "Faça as escolhas"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
