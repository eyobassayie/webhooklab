import type { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AppLayout } from "./components/Layout";
import { LoadingState } from "./components/states";
import { ToastProvider } from "./components/Toast";
import { RealtimeProvider } from "./context/realtime";
import { SessionProvider, useSession } from "./context/session";
import { LoginPage, RegisterPage } from "./pages/AuthPages";
import { DeliveriesPage } from "./pages/DeliveriesPage";
import { DestinationsPage } from "./pages/DestinationsPage";
import { EndpointsPage } from "./pages/EndpointsPage";
import { EventsPage } from "./pages/EventsPage";
import { OverviewPage } from "./pages/OverviewPage";
import { SettingsPage } from "./pages/SettingsPage";

function RequireAuth({ children }: { children: ReactNode }) {
  const { status, workspace } = useSession();
  const location = useLocation();
  if (status === "loading") return <LoadingState className="h-full" label="Loading session…" />;
  if (status === "anonymous") return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (!workspace) return <LoadingState className="h-full" label="Loading workspace…" />;
  return <>{children}</>;
}

function PublicOnly({ children }: { children: ReactNode }) {
  const { status } = useSession();
  if (status === "loading") return <LoadingState className="h-full" />;
  if (status === "authenticated") return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <SessionProvider>
          <Routes>
            <Route path="/login" element={<PublicOnly><LoginPage /></PublicOnly>} />
            <Route path="/register" element={<PublicOnly><RegisterPage /></PublicOnly>} />
            <Route
              element={
                <RequireAuth>
                  <RealtimeProvider>
                    <AppLayout />
                  </RealtimeProvider>
                </RequireAuth>
              }
            >
              <Route index element={<OverviewPage />} />
              <Route path="endpoints" element={<EndpointsPage />} />
              <Route path="events" element={<EventsPage />} />
              <Route path="destinations" element={<DestinationsPage />} />
              <Route path="deliveries" element={<DeliveriesPage />} />
              <Route path="settings" element={<SettingsPage />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </SessionProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}
