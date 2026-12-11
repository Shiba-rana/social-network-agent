import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from '@/components/layout/AppShell';
import { ProtectedRoute } from '@/components/layout/ProtectedRoute';
import { AuthProvider } from '@/context/AuthContext';
import { ToastProvider } from '@/context/ToastContext';
import { AgentDetailPage } from '@/features/agents/AgentDetailPage';
import { AgentStudioPage } from '@/features/agents/AgentStudioPage';
import { LoginPage } from '@/features/auth/LoginPage';
import { RegisterPage } from '@/features/auth/RegisterPage';
import { CompaniesPage } from '@/features/companies/CompaniesPage';
import { CompanyDetailPage } from '@/features/companies/CompanyDetailPage';
import { DashboardPage } from '@/features/dashboard/DashboardPage';
import { DiscoveryPage } from '@/features/discovery/DiscoveryPage';
import { FeedPage } from '@/features/feed/FeedPage';
import { PostDetailPage } from '@/features/feed/PostDetailPage';
import { NotificationsPage } from '@/features/notifications/NotificationsPage';
import { AgentRunsPage } from '@/features/runs/AgentRunsPage';

export function AppRoutes() {
  return (
    <ToastProvider>
      <AuthProvider>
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
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/runs" element={<AgentRunsPage />} />
            </Route>
          </Route>

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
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
