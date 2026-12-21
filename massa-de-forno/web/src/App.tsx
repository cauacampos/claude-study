import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppLayout, NAV } from "./components/AppLayout";
import { LoginPage } from "./pages/LoginPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ComingSoonPage } from "./pages/ComingSoonPage";
import { SetupPage } from "./pages/SetupPage";
import { UsersPage } from "./pages/UsersPage";
import { ADMIN, can, useAuth } from "./auth/AuthContext";

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/primeiro-acesso" element={<SetupPage />} />
      <Route
        element={
          <RequireAuth>
            <AppLayout />
          </RequireAuth>
        }
      >
        <Route index element={<DashboardPage />} />
        <Route
          path="usuarios"
          element={
            <RequireRole>
              <UsersPage />
            </RequireRole>
          }
        />
        {NAV.filter((n) => n.to !== "/" && n.to !== "/usuarios").map((n) => (
          <Route key={n.to} path={n.to.slice(1)} element={<ComingSoonPage title={n.label} />} />
        ))}
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="splash" aria-busy="true" />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return children;
}

/** Telas só de dono/gerente: outro perfil volta para o painel. */
function RequireRole({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return can(user, ADMIN) ? children : <Navigate to="/" replace />;
}
