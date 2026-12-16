import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { AdminRoute, ProtectedRoute } from '@/components/ProtectedRoute';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';

// Route-level code splitting: each page loads on demand instead of
// shipping every page (and heavy deps like charts) in the main chunk.
const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const BeneficiariesPage = lazy(() => import('@/pages/BeneficiariesPage').then((m) => ({ default: m.BeneficiariesPage })));
const TransfersPage = lazy(() => import('@/pages/TransfersPage').then((m) => ({ default: m.TransfersPage })));
const SchedulesPage = lazy(() => import('@/pages/SchedulesPage').then((m) => ({ default: m.SchedulesPage })));
const ScheduleDetailPage = lazy(() => import('@/pages/ScheduleDetailPage').then((m) => ({ default: m.ScheduleDetailPage })));
const InstallmentsPage = lazy(() => import('@/pages/InstallmentsPage').then((m) => ({ default: m.InstallmentsPage })));
const InstallmentDetailPage = lazy(() =>
  import('@/pages/InstallmentDetailPage').then((m) => ({ default: m.InstallmentDetailPage })),
);
const BulkPage = lazy(() => import('@/pages/BulkPage').then((m) => ({ default: m.BulkPage })));
const TransactionsPage = lazy(() => import('@/pages/TransactionsPage').then((m) => ({ default: m.TransactionsPage })));
const TransactionDetailPage = lazy(() =>
  import('@/pages/TransactionDetailPage').then((m) => ({ default: m.TransactionDetailPage })),
);
const PayeePage = lazy(() => import('@/pages/PayeePage').then((m) => ({ default: m.PayeePage })));
const NotificationsPage = lazy(() => import('@/pages/NotificationsPage').then((m) => ({ default: m.NotificationsPage })));
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const AdminPage = lazy(() => import('@/pages/AdminPage').then((m) => ({ default: m.AdminPage })));
const TimeTravelPage = lazy(() => import('@/pages/TimeTravelPage').then((m) => ({ default: m.TimeTravelPage })));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));

function PageFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-500" role="status">
      Loading…
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />

        <Route element={<ProtectedRoute />}>
          <Route element={<AppShell />}>
            <Route index element={<DashboardPage />} />
            <Route path="payee" element={<PayeePage />} />
            <Route path="transfers" element={<TransfersPage />} />
            <Route path="schedules" element={<SchedulesPage />} />
            <Route path="schedules/:id" element={<ScheduleDetailPage />} />
            <Route path="installments" element={<InstallmentsPage />} />
            <Route path="installments/:id" element={<InstallmentDetailPage />} />
            <Route path="beneficiaries" element={<BeneficiariesPage />} />
            <Route path="bulk" element={<BulkPage />} />
            <Route path="transactions" element={<TransactionsPage />} />
            <Route path="transactions/:id" element={<TransactionDetailPage />} />
            <Route path="notifications" element={<NotificationsPage />} />
            <Route path="settings" element={<SettingsPage />} />

            <Route element={<AdminRoute />}>
              <Route path="admin" element={<AdminPage />} />
              <Route path="time-travel" element={<TimeTravelPage />} />
            </Route>

            <Route path="404" element={<NotFoundPage />} />
            <Route path="*" element={<Navigate to="/404" replace />} />
          </Route>
        </Route>
      </Routes>
    </Suspense>
  );
}
