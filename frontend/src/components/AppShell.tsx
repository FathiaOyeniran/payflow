import * as React from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeftRight,
  Bell,
  Building2,
  CalendarClock,
  CreditCard,
  FlaskConical,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  ReceiptText,
  ShieldCheck,
  Sparkles,
  Users,
  WalletCards,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/lib/api';
import type { Notification } from '@/lib/types';
import { cn } from '@/lib/utils';
import { Avatar, Badge, Button } from '@/components/ui';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  end?: boolean;
  adminOnly?: boolean;
}

const navSections: Array<{ label: string; items: NavItem[] }> = [
  {
    label: 'Overview',
    items: [
      { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
      { to: '/payee', label: 'Payee desk', icon: WalletCards },
    ],
  },
  {
    label: 'Payments',
    items: [
      { to: '/transfers', label: 'Transfers', icon: ArrowLeftRight },
      { to: '/schedules', label: 'Scheduled', icon: CalendarClock },
      { to: '/installments', label: 'Installments', icon: ListChecks },
      { to: '/beneficiaries', label: 'Beneficiaries', icon: Users },
      { to: '/bulk', label: 'Bulk & approvals', icon: Building2 },
    ],
  },
  {
    label: 'Records',
    items: [
      { to: '/transactions', label: 'Transactions', icon: ReceiptText },
      { to: '/notifications', label: 'Notifications', icon: Bell },
    ],
  },
  {
    label: 'Control',
    items: [
      { to: '/admin', label: 'Admin console', icon: ShieldCheck, adminOnly: true },
      { to: '/time-travel', label: 'Time travel', icon: FlaskConical, adminOnly: true },
    ],
  },
];

function navClass(active: boolean) {
  return cn(
    'group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-colors',
    active ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
  );
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center gap-2.5 px-5">
        <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-600 text-white shadow-sm">
          <CreditCard className="h-5 w-5" />
        </div>
        <div>
          <p className="text-base font-extrabold tracking-tight text-slate-900">Payflow</p>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">Scheduled payments</p>
        </div>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
        {navSections.map((section) => {
          const items = section.items.filter((item) => !item.adminOnly || user?.role === 'ADMIN');
          if (items.length === 0) return null;
          return (
            <div key={section.label}>
              <p className="mb-1.5 px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">{section.label}</p>
              <div className="space-y-0.5">
                {items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={'end' in item ? item.end : false}
                    onClick={onNavigate}
                    className={({ isActive }) => navClass(isActive)}
                  >
                    <item.icon className="h-4.5 w-4.5 h-[18px] w-[18px]" />
                    {item.label}
                  </NavLink>
                ))}
              </div>
            </div>
          );
        })}
      </nav>

      <div className="space-y-3 border-t border-slate-100 p-3">
        <div className="rounded-xl bg-gradient-to-br from-brand-600 to-indigo-700 p-3.5 text-white">
          <div className="flex items-center gap-2 text-xs font-semibold">
            <Sparkles className="h-3.5 w-3.5" />
            Simulation environment
          </div>
          <p className="mt-1 text-[11px] leading-relaxed text-brand-100">
            All money is simulated. Provider calls run in test mode and no real funds move.
          </p>
        </div>
        <div className="flex items-center gap-2.5 rounded-xl px-2 py-1.5">
          <Avatar name={user?.fullName} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-800">{user?.fullName}</p>
            <p className="truncate text-xs text-slate-500">{user?.role?.replace(/_/g, ' ')}</p>
          </div>
          <Button variant="ghost" size="icon" onClick={handleLogout} title="Sign out">
            <LogOut className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}

export function AppShell() {
  const { user } = useAuth();
  const location = useLocation();
  const [mobileOpen, setMobileOpen] = React.useState(false);

  const { data: notifications } = useQuery({
    queryKey: ['notifications', 'badge'],
    queryFn: async () => (await api.get<{ items: Notification[]; unread: number }>('/notifications?pageSize=1')).data,
    refetchInterval: 45_000,
  });

  React.useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  return (
    <div className="min-h-screen bg-slate-50">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-[264px] border-r border-slate-200 bg-white lg:block">
        <SidebarContent />
      </aside>

      {mobileOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-[280px] bg-white shadow-2xl">
            <button
              className="focus-ring absolute right-3 top-4 rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
              onClick={() => setMobileOpen(false)}
              aria-label="Close menu"
            >
              <X className="h-5 w-5" />
            </button>
            <SidebarContent onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      ) : null}

      <div className="lg:pl-[264px]">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" className="lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
              <Menu className="h-5 w-5" />
            </Button>
            <div className="hidden sm:block">
              <p className="text-xs font-medium text-slate-400">Signed in as</p>
              <p className="text-sm font-semibold text-slate-800">{user?.fullName}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone="warning" className="hidden sm:inline-flex">
              Test mode
            </Badge>
            {user?.role === 'ADMIN' ? (
              <Badge tone="purple" className="hidden sm:inline-flex">
                Admin
              </Badge>
            ) : null}
            <NavLink
              to="/notifications"
              className="focus-ring relative rounded-xl p-2.5 text-slate-500 transition hover:bg-slate-100 hover:text-slate-800"
              aria-label="Notifications"
            >
              <Bell className="h-5 w-5" />
              {notifications?.unread ? (
                <span className="absolute right-1.5 top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">
                  {notifications.unread > 9 ? '9+' : notifications.unread}
                </span>
              ) : null}
            </NavLink>
            <NavLink to="/settings" className="focus-ring rounded-full">
              <Avatar name={user?.fullName} className="h-9 w-9 border border-white shadow-sm" />
            </NavLink>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1440px] p-4 sm:p-6 lg:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
