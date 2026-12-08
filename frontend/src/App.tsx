import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/AppShell';
import { AdminRoute, ProtectedRoute } from '@/components/ProtectedRoute';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { BeneficiariesPage } from '@/pages/BeneficiariesPage';
import { TransfersPage } from '@/pages/TransfersPage';
import { SchedulesPage } from '@/pages/SchedulesPage';
import { ScheduleDetailPage } from '@/pages/ScheduleDetailPage';
import { InstallmentsPage } from '@/pages/InstallmentsPage';
import { InstallmentDetailPage } from '@/pages/InstallmentDetailPage';
import { BulkPage } from '@/pages/BulkPage';
import { TransactionsPage } from '@/pages/TransactionsPage';
import { TransactionDetailPage } from '@/pages/TransactionDetailPage';
import { PayeePage } from '@/pages/PayeePage';
import { NotificationsPage } from '@/pages/NotificationsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { AdminPage } from '@/pages/AdminPage';
import { TimeTravelPage } from '@/pages/TimeTravelPage';
import { NotFoundPage } from '@/pages/NotFoundPage';

export default function App() {
  return (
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
  );
}
