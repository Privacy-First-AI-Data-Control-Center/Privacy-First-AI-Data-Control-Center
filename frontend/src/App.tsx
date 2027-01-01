import { useEffect, useState } from 'react';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { PairPage } from './pages/PairPage';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { ProtectedRoute } from './components/ProtectedRoute';
import { AuthProvider } from './context/AuthContext';
import { WorkspaceProvider } from './context/WorkspaceContext';
import { AlertsPage } from './pages/AlertsPage';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { DashboardPage } from './pages/DashboardPage';
import { DevicesPage } from './pages/DevicesPage';
import { EventsPage } from './pages/EventsPage';
import { IntegrationsPage } from './pages/IntegrationsPage';
import { LoginPage } from './pages/LoginPage';
import { PoliciesPage } from './pages/PoliciesPage';
import { RegisterPage } from './pages/RegisterPage';
import { SettingsPage } from './pages/SettingsPage';
import { SimulatorPage } from './pages/SimulatorPage';

export function AppRoutes() {
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const [reference, setReference] = useState('');
  useEffect(() => {
    if (pathname === '/pair' && hash) {
      setReference(/^#[a-f0-9]{64}$/i.test(hash) ? hash.slice(1) : '');
      navigate('/pair', { replace: true });
    } else if (!['/pair', '/login', '/register'].includes(pathname)) setReference('');
  }, [pathname, hash, navigate]);
  if (pathname === '/pair' && hash) return null;
  return (
    <Routes>
      <Route path="/login" element={<LoginPage pairing={Boolean(reference)} />} />
      <Route path="/register" element={<RegisterPage />} />

      <Route
        element={
          <ProtectedRoute>
            <AppShell />
          </ProtectedRoute>
        }
      >
        <Route path="pair" element={<PairPage key={reference} reference={reference} />} />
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
        <Route path="settings" element={<SettingsPage />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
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
