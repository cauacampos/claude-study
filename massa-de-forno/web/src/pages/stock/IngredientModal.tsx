import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { api } from "../../api/client";
import type { Ingredient, Supplier } from "../../api/types";
import { Modal } from "../../components/Modal";
import { parseQty } from "./stock";

const STOCK_UNITS = ["kg", "g", "l", "ml", "un"];
/** Conversão automática que a API já conhece para cada unidade de estoque. */
const STANDARD: Record<string, string> = { kg: "g", g: "kg", l: "ml", ml: "l" };

interface UnitRow {
  name: string;
  factor: string;
}

/** Cadastro / edição de insumo (dono e gerente), com as unidades de compra. */
export function IngredientModal({
  ingredient,
  suppliers,
  onClose,
  onSaved,
  onPartial,
}: {
  ingredient: Ingredient | null;
  suppliers: Supplier[];
  onClose: () => void;
  onSaved: (i: Ingredient, created: boolean) => Promise<void>;
  /** Parte da edição foi gravada antes de um erro: a lista precisa ser recarregada. */
  onPartial: () => void;
}) {
  const editing = ingredient !== null;
  const [name, setName] = useState(ingredient?.name ?? "");
  const [unit, setUnit] = useState(ingredient?.unit ?? "kg");
  const [stock, setStock] = useState("");
  const initialCost = ingredient ? String(ingredient.costPerUnitCents / 100).replace(".", ",") : "";
  const [cost, setCost] = useState(initialCost);
  const [minStock, setMinStock] = useState(ingredient ? String(ingredient.minStock).replace(".", ",") : "");
  const [maxStock, setMaxStock] = useState(ingredient?.maxStock != null ? String(ingredient.maxStock).replace(".", ",") : "");
  const [supplierId, setSupplierId] = useState(ingredient?.preferredSupplierId ? String(ingredient.preferredSupplierId) : "");
  const [purchaseUnit, setPurchaseUnit] = useState(ingredient?.purchaseUnit ?? "");
  const [units, setUnits] = useState<UnitRow[]>(
    ingredient?.units.map((u) => ({ name: u.name, factor: String(u.factor).replace(".", ",") })) ?? [],
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setError("Informe o nome do insumo.");
    const min = parseQty(minStock || "0");
    const max = maxStock.trim() ? parseQty(maxStock) : null;
    const costN = parseQty(cost || "0");
    const stockN = parseQty(stock || "0");
    if (min === null) return setError("Estoque mínimo inválido.");
    if (maxStock.trim() && (max === null || max <= 0)) return setError("Estoque ideal inválido.");
    if (max !== null && max < min) return setError("O estoque ideal não pode ser menor que o mínimo.");
    if (costN === null) return setError("Custo inválido.");
    if (stockN === null) return setError("Estoque inicial inválido.");
    const cleanUnits = units.filter((u) => u.name.trim() || u.factor.trim());
    const parsedUnits: { name: string; factor: number }[] = [];
    for (const u of cleanUnits) {
      const f = parseQty(u.factor);
      if (!u.name.trim() || f === null || f <= 0) return setError("Cada unidade de compra precisa de nome e de quanto vale (maior que 0).");
      parsedUnits.push({ name: u.name.trim().toLowerCase(), factor: f });
    }
    const pu = purchaseUnit.trim().toLowerCase() || null;
    if (pu && pu !== unit && !parsedUnits.some((u) => u.name === pu) && STANDARD[unit] !== pu) {
      return setError(`A unidade de compra "${pu}" precisa estar na lista de unidades abaixo.`);
    }
    const body = {
      name: name.trim(),
      minStock: min,
      maxStock: max,
      // Só manda o custo se foi mexido: uma entrada feita enquanto o modal estava aberto não é desfeita.
      costPerUnitCents: !editing || cost !== initialCost ? Math.round(costN * 100) : undefined,
      preferredSupplierId: supplierId ? Number(supplierId) : null,
      purchaseUnit: pu,
    };
    setSaving(true);
    setError(null);
    let unitsSaved = false;
    try {
      let saved: Ingredient;
      if (editing) {
        // Unidades antes: a unidade de compra pode ser uma que acabou de ser criada.
        await api<Ingredient>(`/ingredients/${ingredient.id}/units`, { method: "PUT", body: parsedUnits });
        unitsSaved = true;
        saved = await api<Ingredient>(`/ingredients/${ingredient.id}`, { method: "PATCH", body });
      } else {
        saved = await api<Ingredient>("/ingredients", { method: "POST", body: { ...body, unit, stockQuantity: stockN, units: parsedUnits } });
      }
      await onSaved(saved, !editing);
    } catch (err) {
      const m = err instanceof Error ? err.message : "Não foi possível salvar";
      setError(unitsSaved ? `${m}. As unidades de compra já foram salvas; o resto não.` : m);
      if (unitsSaved) onPartial();
      setSaving(false);
    }
  };

  return (
    <Modal title={editing ? `Editar ${ingredient.name}` : "Novo insumo"} onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label className="field">
          <span>Nome</span>
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="ex.: Farinha de trigo" />
        </label>
        <div className="stock-panel__qty">
          <label className="field">
            <span>Unidade de estoque</span>
            <select value={unit} disabled={editing} onChange={(e) => setUnit(e.target.value)}>
              {STOCK_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </label>
          {!editing && (
            <label className="field">
              <span>Estoque inicial ({unit})</span>
              <input inputMode="decimal" value={stock} onChange={(e) => setStock(e.target.value)} placeholder="0" />
            </label>
          )}
        </div>
        {editing && <p className="muted small">A unidade de estoque não muda depois de cadastrado (o histórico está nela).</p>}
        <div className="stock-panel__qty">
          <label className="field">
            <span>Mínimo ({unit})</span>
            <input inputMode="decimal" value={minStock} onChange={(e) => setMinStock(e.target.value)} placeholder="0" />
          </label>
          <label className="field">
            <span>Ideal ({unit}, opcional)</span>
            <input inputMode="decimal" value={maxStock} onChange={(e) => setMaxStock(e.target.value)} placeholder="o dobro do mínimo" />
          </label>
        </div>
        <label className="field">
          <span>Custo por {unit} (R$)</span>
          <input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0,00" />
        </label>
        <div className="stock-panel__qty">
          <label className="field">
            <span>Fornecedor preferido</span>
            <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Nenhum</option>
              {suppliers
                .filter((s) => s.active || String(s.id) === supplierId)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </label>
          <label className="field">
            <span>Compra em (opcional)</span>
            <input value={purchaseUnit} maxLength={20} onChange={(e) => setPurchaseUnit(e.target.value)} placeholder={`ex.: caixa, ${unit}`} />
          </label>
        </div>

        <fieldset className="stock-units">
          <legend>Unidades de compra</legend>
          <p className="muted small">Ex.: 1 caixa = 5 {unit}. Usadas para dar entrada e nos pedidos de compra.</p>
          {units.map((u, idx) => (
            <div key={idx} className="stock-units__row field">
              <input aria-label="Nome da unidade" value={u.name} maxLength={20} placeholder="caixa" onChange={(e) => setUnits((l) => l.map((x, j) => (j === idx ? { ...x, name: e.target.value } : x)))} />
              <span className="muted small">=</span>
              <input aria-label={`Quanto vale em ${unit}`} inputMode="decimal" value={u.factor} placeholder="5" onChange={(e) => setUnits((l) => l.map((x, j) => (j === idx ? { ...x, factor: e.target.value } : x)))} />
              <span className="muted small">{unit}</span>
              <button type="button" className="icon-btn icon-btn--ghost" aria-label="Remover unidade" onClick={() => setUnits((l) => l.filter((_, j) => j !== idx))}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          <button type="button" className="btn btn--small" onClick={() => setUnits((l) => [...l, { name: "", factor: "" }])}>
            <Plus size={14} aria-hidden /> Adicionar unidade
          </button>
        </fieldset>

        {error && (
          <p className="alert" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="btn btn--primary" disabled={saving}>
          {saving ? "Salvando…" : editing ? "Salvar" : "Cadastrar insumo"}
        </button>
      </form>
    </Modal>
  );
}
