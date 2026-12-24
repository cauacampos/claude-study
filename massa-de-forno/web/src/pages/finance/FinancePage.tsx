import { useState } from "react";
import { ArrowDownCircle, ArrowUpCircle, CalendarClock, CreditCard, Landmark, Receipt, Wallet } from "lucide-react";
import { ADMIN, can, useAuth } from "../../auth/AuthContext";
import { ReceivablesTab } from "./ReceivablesTab";
import { PayablesTab } from "./PayablesTab";
import { PaidTab } from "./PaidTab";
import { RecurringTab } from "./RecurringTab";
import { CashHistoryTab } from "./CashHistoryTab";
import { PaymentMethodsTab } from "./PaymentMethodsTab";

type Tab = "receber" | "pagar" | "pagas" | "fixas" | "caixas" | "formas";

const TABS: { value: Tab; label: string; icon: typeof Wallet; admin: boolean }[] = [
  { value: "receber", label: "A receber", icon: ArrowDownCircle, admin: false },
  { value: "pagar", label: "A pagar", icon: ArrowUpCircle, admin: true },
  { value: "pagas", label: "Contas pagas", icon: Receipt, admin: true },
  { value: "fixas", label: "Contas fixas", icon: CalendarClock, admin: true },
  { value: "caixas", label: "Caixas", icon: Landmark, admin: true },
  { value: "formas", label: "Formas de pagamento", icon: CreditCard, admin: false },
];

/** Financeiro: contas a receber e a pagar, contas fixas, histórico de caixas e formas de pagamento. */
export function FinancePage() {
  const { user } = useAuth();
  const isAdmin = can(user, ADMIN);
  const tabs = TABS.filter((t) => isAdmin || !t.admin);
  const [tab, setTab] = useState<Tab>(() => {
    const saved = sessionStorage.getItem("mdf.financeiro.aba") as Tab | null;
    return saved && tabs.some((t) => t.value === saved) ? saved : "receber";
  });
  const choose = (t: Tab) => {
    setTab(t);
    sessionStorage.setItem("mdf.financeiro.aba", t);
  };

  return (
    <div className="page finance-page">
      <header className="page__head">
        <h1>
          <Wallet size={24} aria-hidden /> Financeiro
        </h1>
      </header>
      <div className="chips-wrap finance-tabs" role="group" aria-label="Parte do financeiro">
        {tabs.map(({ value, label, icon: Icon }) => (
          <button key={value} type="button" className="cat-tab" aria-pressed={tab === value} onClick={() => choose(value)}>
            <Icon size={16} aria-hidden /> {label}
          </button>
        ))}
      </div>
      {tab === "receber" && <ReceivablesTab />}
      {tab === "pagar" && isAdmin && <PayablesTab onShowPaid={() => choose("pagas")} />}
      {tab === "pagas" && isAdmin && <PaidTab />}
      {tab === "fixas" && isAdmin && <RecurringTab />}
      {tab === "caixas" && isAdmin && <CashHistoryTab />}
      {tab === "formas" && <PaymentMethodsTab isAdmin={isAdmin} />}
    </div>
  );
}
