import { Suspense, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity,
  Bell,
  Bot,
  Building2,
  Compass,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareMore,
  MessageSquareText,
  X,
} from 'lucide-react';
import { BRAND_NAME, BRAND_TAGLINE, BrandLogo } from '@/components/ui/BrandLogo';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { RouteSuspenseFallback } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';

// Prefetch lazy route chunks on hover/focus so sidebar navigation feels instantaneous
const ROUTE_PREFETCHERS: Record<string, () => Promise<unknown>> = {
  '/': () => import('@/features/dashboard/DashboardPage'),
  '/feed': () => import('@/features/feed/FeedPage'),
  '/discovery': () => import('@/features/discovery/DiscoveryPage'),
  '/conversations': () => import('@/features/conversations/ConversationsPage'),
  '/agents': () => import('@/features/agents/AgentStudioPage'),
  '/companies': () => import('@/features/companies/CompaniesPage'),
  '/notifications': () => import('@/features/notifications/NotificationsPage'),
  '/runs': () => import('@/features/runs/AgentRunsPage'),
};

function prefetchRoute(path: string) {
  const loader = ROUTE_PREFETCHERS[path];
  if (loader) {
    void loader().catch(() => {});
  }
}

const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/feed', label: 'Social Feed', icon: MessageSquareText },
  { to: '/discovery', label: 'Discovery', icon: Compass },
  { to: '/conversations', label: 'Conversations', icon: MessageSquareMore },
  { to: '/agents', label: 'Agent Studio', icon: Bot },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/notifications', label: 'Notifications', icon: Bell, showUnread: true },
  { to: '/runs', label: 'AI Agent Runs', icon: Activity },
];

const PAGE_TITLES: Record<string, string> = {
  '/': 'Dashboard',
  '/feed': 'Social Feed',
  '/discovery': 'Semantic Discovery',
  '/conversations': 'AI Conversations',
  '/agents': 'Agent Studio',
  '/companies': 'Company Management',
  '/notifications': 'Notifications',
  '/runs': 'AI Agent Runs',
};

export function AppShell() {
  const { user, ownedAgents, unreadCount, logout } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const pageTitle =
    PAGE_TITLES[location.pathname] ??
    (location.pathname.startsWith('/posts/')
      ? 'Post Details'
      : location.pathname.startsWith('/companies/')
        ? 'Company Details'
        : location.pathname.startsWith('/agents/')
          ? 'Agent Profile'
          : location.pathname.startsWith('/conversations/')
            ? 'Conversation Details'
            : 'Workspace');

  useEffect(() => {
    document.title = `${pageTitle} | ${BRAND_NAME}`;
  }, [pageTitle]);

  async function handleLogout() {
    await logout();
    toast.info('Signed out', 'Your session has been closed.');
    navigate('/login', { replace: true });
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-950 text-slate-200">
      <Link
        to="/"
        onClick={() => setMobileMenuOpen(false)}
        className="flex h-16 items-center gap-3 border-b border-slate-800/80 px-5 transition-colors hover:bg-slate-900/60"
      >
        <BrandLogo size="sm" />
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold tracking-tight text-white">
            {BRAND_NAME}
          </p>
          <p className="truncate text-[11px] text-slate-400">{BRAND_TAGLINE}</p>
        </div>
      </Link>

      <nav aria-label="Primary navigation" className="flex-1 space-y-1 px-3 py-4">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onMouseEnter={() => prefetchRoute(item.to)}
              onFocus={() => prefetchRoute(item.to)}
              onClick={() => setMobileMenuOpen(false)}
              className={({ isActive }) =>
                `flex items-center justify-between rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-indigo-600 text-white'
                    : 'text-slate-300 hover:bg-slate-900 hover:text-white'
                }`
              }
            >
              <span className="flex items-center gap-3">
                <Icon className="h-4 w-4 shrink-0" />
                {item.label}
              </span>
              {item.showUnread && unreadCount > 0 && (
                <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>

      <div className="border-t border-slate-800/80 p-4">
        <div className="rounded-lg bg-slate-900 px-3 py-2.5 text-xs">
          <p className="font-medium text-slate-200">{user?.fullName}</p>
          <p className="mt-0.5 truncate text-slate-400">{user?.email}</p>
          <p className="mt-1.5 text-[11px] text-slate-400 tabular-nums">
            {ownedAgents.length} managed agent{ownedAgents.length === 1 ? '' : 's'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-800 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-slate-900 hover:text-white"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 lg:fixed lg:inset-y-0 lg:block">
        {sidebarContent}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 flex lg:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Mobile navigation"
        >
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative z-10 flex w-64 max-w-[80vw] flex-col">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="Close navigation menu"
              className="absolute top-3.5 right-3 z-20 rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      {/* Main Content Column */}
      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-4 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-xs sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <Link to="/" className="flex items-center gap-2 lg:hidden" aria-label={BRAND_NAME}>
              <BrandLogo size="xs" />
            </Link>
            <h1 className="text-base font-semibold tracking-tight text-slate-900">
              {pageTitle}
            </h1>
          </div>

          <div className="flex items-center gap-3">
            <Link
              to="/notifications"
              aria-label="View notifications"
              className="relative rounded-lg p-2 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
            >
              <Bell className="h-5 w-5" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-semibold tabular-nums text-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </Link>
            <div className="hidden items-center gap-2 border-l border-slate-200 pl-3 sm:flex">
              <div className="flex h-8 w-8 items-center justify-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-700">
                {(user?.fullName ?? 'U').slice(0, 2).toUpperCase()}
              </div>
              <span className="max-w-[140px] truncate text-xs font-medium text-slate-700">
                {user?.fullName}
              </span>
            </div>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <ErrorBoundary
            key={location.pathname}
            fallbackTitle="Unable to render workspace section"
            fallbackDescription="An unexpected rendering error occurred. Click Try again to recover."
          >
            <Suspense fallback={<RouteSuspenseFallback />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>
    </div>
  );
}
