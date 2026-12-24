import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppLayout, NAV } from "./components/AppLayout";
import { LoginPage } from "./pages/LoginPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { SetupPage } from "./pages/SetupPage";
import { UsersPage } from "./pages/UsersPage";
import { ADMIN, CASHIER, FLOOR, KITCHEN, can, useAuth } from "./auth/AuthContext";
import type { Role } from "./api/types";
import { OrdersPage } from "./pages/orders/OrdersPage";
import { CheckoutPage } from "./pages/checkout/CheckoutPage";
import { CatalogPage } from "./pages/CatalogPage";
import { OnlineCheckoutPage } from "./pages/online/OnlineCheckoutPage";
import { TrackOrderPage } from "./pages/online/TrackOrderPage";
import { TableOrderPage } from "./pages/TableOrderPage";
import { KitchenPage } from "./pages/kitchen/KitchenPage";
import { TablesPage } from "./pages/tables/TablesPage";
import { StockPage } from "./pages/stock/StockPage";
import { FinancePage } from "./pages/finance/FinancePage";
import { ReportsPage } from "./pages/reports/ReportsPage";
import { PrivacyNoticePage } from "./pages/PrivacyNoticePage";
import { PrivacyPage } from "./pages/privacy/PrivacyPage";

export function App() {
  return (
    <Routes>
      {/* Cardápio aberto aos clientes, sem login. */}
      <Route path="/" element={<CatalogPage />} />
      {/* QR code da mesa: o cliente pede sem login (o garçom confirma). */}
      <Route path="/mesa/:token" element={<TableOrderPage />} />
      <Route path="/pedido" element={<OnlineCheckoutPage />} />
      <Route path="/pedido/:code" element={<TrackOrderPage />} />
      {/* Aviso de privacidade (LGPD), aberto a todos. */}
      <Route path="/privacidade" element={<PrivacyNoticePage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route path="/primeiro-acesso" element={<SetupPage />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route path="painel" element={<DashboardPage />} />
        <Route
          path="usuarios"
          element={
            <RequireRole roles={ADMIN}>
              <UsersPage />
            </RequireRole>
          }
        />
        <Route
          path="pedidos"
          element={
            <RequireRole roles={FLOOR}>
              <OrdersPage />
            </RequireRole>
          }
        />
        <Route
          path="mesas"
          element={
            <RequireRole roles={FLOOR}>
              <TablesPage />
            </RequireRole>
          }
        />
        {/* Cozinha: todos veem (o garçom acompanha os prontos); a fila é a mesma da API. */}
        <Route path="cozinha" element={<KitchenPage />} />
        <Route
          path="caixa"
          element={
            <RequireRole roles={CASHIER}>
              <CheckoutPage />
            </RequireRole>
          }
        />
        <Route
          path="estoque"
          element={
            <RequireRole roles={KITCHEN}>
              <StockPage />
            </RequireRole>
          }
        />
        <Route
          path="financeiro"
          element={
            <RequireRole roles={CASHIER}>
              <FinancePage />
            </RequireRole>
          }
        />
        <Route
          path="relatorios"
          element={
            <RequireRole roles={ADMIN}>
              <ReportsPage />
            </RequireRole>
          }
        />
        <Route
          path="privacidade-gestao"
          element={
            <RequireRole roles={ADMIN}>
              <PrivacyPage />
            </RequireRole>
          }
        />
        {NAV.filter((n) => !["/painel", "/usuarios", "/pedidos", "/caixa", "/mesas", "/cozinha", "/estoque", "/financeiro", "/relatorios", "/privacidade-gestao"].includes(n.to)).map((n) => (
          <Route key={n.to} path={n.to.slice(1)} element={<ComingSoonPage title={n.label} />} />
        ))}
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading, restoreError, retry, logout } = useAuth();
  const location = useLocation();
  if (loading) return <div className="splash" aria-busy="true" />;
  if (!user && restoreError) {
    return (
      <div className="splash splash--error" role="alert">
        <p>{restoreError}</p>
        <div className="splash__actions">
          <button type="button" className="btn btn--primary" onClick={retry}>
            Tentar de novo
          </button>
          <button type="button" className="btn" onClick={() => void logout()}>
            Sair
          </button>
        </div>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

/** Tela restrita a alguns perfis: os outros voltam para o painel. */
function RequireRole({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  const { user } = useAuth();
  return can(user, roles) ? children : <Navigate to="/painel" replace />;
}
