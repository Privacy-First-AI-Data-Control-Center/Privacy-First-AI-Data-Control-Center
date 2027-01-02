import { lazy, Suspense, useEffect, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { WorkspaceProvider } from './context/WorkspaceContext';

const ProtectedRoute = lazy(() =>
  import('./components/ProtectedRoute').then((m) => ({ default: m.ProtectedRoute })),
);

const ReviewPage = lazy(() =>
  import('./pages/ReviewPage').then((m) => ({ default: m.ReviewPage })),
);
const ReportsPage = lazy(() =>
  import('./pages/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const ApprovalsPage = lazy(() =>
  import('./pages/ApprovalsPage').then((m) => ({ default: m.ApprovalsPage })),
);
const PairPage = lazy(() =>
  import('./pages/PairPage').then((m) => ({ default: m.PairPage })),
);
const AppShell = lazy(() =>
  import('./components/AppShell').then((m) => ({ default: m.AppShell })),
);
const AlertsPage = lazy(() =>
  import('./pages/AlertsPage').then((m) => ({ default: m.AlertsPage })),
);
const AuditLogsPage = lazy(() =>
  import('./pages/AuditLogsPage').then((m) => ({ default: m.AuditLogsPage })),
);
const DashboardPage = lazy(() =>
  import('./pages/DashboardPage').then((m) => ({ default: m.DashboardPage })),
);
const DevicesPage = lazy(() =>
  import('./pages/DevicesPage').then((m) => ({ default: m.DevicesPage })),
);
const EventsPage = lazy(() =>
  import('./pages/EventsPage').then((m) => ({ default: m.EventsPage })),
);
const IntegrationsPage = lazy(() =>
  import('./pages/IntegrationsPage').then((m) => ({
    default: m.IntegrationsPage,
  })),
);
const LoginPage = lazy(() =>
  import('./pages/LoginPage').then((m) => ({ default: m.LoginPage })),
);
const PoliciesPage = lazy(() =>
  import('./pages/PoliciesPage').then((m) => ({ default: m.PoliciesPage })),
);
const RegisterPage = lazy(() =>
  import('./pages/RegisterPage').then((m) => ({ default: m.RegisterPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const SimulatorPage = lazy(() =>
  import('./pages/SimulatorPage').then((m) => ({ default: m.SimulatorPage })),
);

export function AppRoutes() {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [reference, setReference] = useState('');
  useEffect(() => {
    if (pathname === '/pair' && hash) {
      setReference(/^#[a-f0-9]{64}$/i.test(hash) ? hash.slice(1) : '');
      navigate('/pair', { replace: true });
    } else if (!['/pair', '/login', '/register'].includes(pathname))
      setReference('');
  }, [pathname, hash, navigate]);
  if (pathname === '/pair' && hash) return null;
  return (
    <Suspense
      fallback={
        <p role="status" className="p-6">
          Loading screen…
        </p>
      }
    >
      <Routes>
        <Route
          path="/login"
          element={<LoginPage pairing={Boolean(reference)} />}
        />
        <Route path="/register" element={<RegisterPage />} />

        <Route
          element={
            <ProtectedRoute>
              <AppShell />
            </ProtectedRoute>
          }
        >
          <Route
            path="pair"
            element={<PairPage key={reference} reference={reference} />}
          />
          <Route index element={<DashboardPage />} />
          <Route path="devices" element={<DevicesPage />} />
          <Route path="integrations" element={<IntegrationsPage />} />
          <Route path="policies" element={<PoliciesPage />} />
          <Route path="simulator" element={<SimulatorPage />} />
          <Route path="events" element={<EventsPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="alerts" element={<AlertsPage />} />
          <Route
            path="audit-logs"
            element={
              <ProtectedRoute requiredPermission="audit:view">
                <AuditLogsPage />
              </ProtectedRoute>
            }
          />
          <Route path="review" element={<ReviewPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <WorkspaceProvider>
          <AppRoutes />
        </WorkspaceProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
