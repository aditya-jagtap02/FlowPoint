import { Activity, LogOut } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';

const AUTH_NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard' },
  { to: '/websites', label: 'Websites' },
  { to: '/audits', label: 'Audits' },
  { to: '/billing', label: 'Billing' },
];

const GUEST_NAV_ITEMS = [
  { to: '/login', label: 'Login' },
  { to: '/register', label: 'Register' },
];

export default function MainLayout() {
  const { isAuthenticated, user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  const navItems = isAuthenticated
    ? [
        ...AUTH_NAV_ITEMS,
        ...(user?.role === 'admin' ? [{ to: '/admin', label: 'Admin' }] : []),
      ]
    : GUEST_NAV_ITEMS;

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <NavLink
            to={isAuthenticated ? '/dashboard' : '/login'}
            className="flex items-center gap-2 font-semibold text-slate-900"
          >
            <Activity className="h-5 w-5 text-indigo-600" />
            <span>FlowPilot</span>
          </NavLink>

          <nav className="flex flex-wrap items-center gap-1 sm:gap-2">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}

            {isAuthenticated && (
              <div className="ml-2 flex items-center gap-2 border-l border-slate-200 pl-3">
                <span className="text-xs text-slate-600">{user?.name}</span>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Logout</span>
                </button>
              </div>
            )}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6">
        <Outlet />
      </main>

      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500">
        FlowPilot — Subscription Website Auditing SaaS
      </footer>
    </div>
  );
}
