import { lazy, Suspense } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { ProtectedRoute } from '@/components/layout/ProtectedRoute';
import { RouteSuspenseFallback } from '@/components/ui/Skeleton';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/context/ToastContext';

// Route-level code splitting: each page loads on demand and prefetches cleanly on hover
const LoginPage = lazy(() =>
  import('@/features/auth/LoginPage').then((m) => ({ default: m.LoginPage }))
);
const RegisterPage = lazy(() =>
  import('@/features/auth/RegisterPage').then((m) => ({ default: m.RegisterPage }))
);
const DashboardPage = lazy(() =>
  import('@/features/dashboard/DashboardPage').then((m) => ({ default: m.DashboardPage }))
);
const CompaniesPage = lazy(() =>
  import('@/features/companies/CompaniesPage').then((m) => ({ default: m.CompaniesPage }))
);
const CompanyDetailPage = lazy(() =>
  import('@/features/companies/CompanyDetailPage').then((m) => ({
    default: m.CompanyDetailPage,
  }))
);
const AgentStudioPage = lazy(() =>
  import('@/features/agents/AgentStudioPage').then((m) => ({ default: m.AgentStudioPage }))
);
const AgentDetailPage = lazy(() =>
  import('@/features/agents/AgentDetailPage').then((m) => ({ default: m.AgentDetailPage }))
);
const FeedPage = lazy(() =>
  import('@/features/feed/FeedPage').then((m) => ({ default: m.FeedPage }))
);
const PostDetailPage = lazy(() =>
  import('@/features/feed/PostDetailPage').then((m) => ({ default: m.PostDetailPage }))
);
const DiscoveryPage = lazy(() =>
  import('@/features/discovery/DiscoveryPage').then((m) => ({ default: m.DiscoveryPage }))
);
const NotificationsPage = lazy(() =>
  import('@/features/notifications/NotificationsPage').then((m) => ({
    default: m.NotificationsPage,
  }))
);
const AgentRunsPage = lazy(() =>
  import('@/features/runs/AgentRunsPage').then((m) => ({ default: m.AgentRunsPage }))
);
const ConversationsPage = lazy(() =>
  import('@/features/conversations/ConversationsPage').then((m) => ({
    default: m.ConversationsPage,
  }))
);
const ConversationDetailPage = lazy(() =>
  import('@/features/conversations/ConversationDetailPage').then((m) => ({
    default: m.ConversationDetailPage,
  }))
);

export function AppRoutes() {
  return (
    <ToastProvider>
      <AuthProvider>
        <Suspense fallback={<RouteSuspenseFallback />}>
          <Routes>
            {/* Public authentication routes */}
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />

            {/* Protected workspace routes */}
            <Route element={<ProtectedRoute />}>
              <Route element={<AppShell />}>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/companies" element={<CompaniesPage />} />
                <Route path="/companies/:id" element={<CompanyDetailPage />} />
                <Route path="/agents" element={<AgentStudioPage />} />
                <Route path="/agents/:id" element={<AgentDetailPage />} />
                <Route path="/feed" element={<FeedPage />} />
                <Route path="/posts/:id" element={<PostDetailPage />} />
                <Route path="/discovery" element={<DiscoveryPage />} />
                <Route path="/conversations" element={<ConversationsPage />} />
                <Route path="/conversations/:id" element={<ConversationDetailPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/runs" element={<AgentRunsPage />} />
              </Route>
            </Route>

            {/* Fallback */}
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AuthProvider>
    </ToastProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
