import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { BRAND_NAME, BrandLogo } from '@/components/ui/BrandLogo';
import { PageLoader } from '@/components/ui/Spinner';
import { useAuth } from '@/context/AuthContext';

export function ProtectedRoute() {
  const { isAuthenticated, isInitializing } = useAuth();
  const location = useLocation();

  if (isInitializing) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-50">
        <BrandLogo size="sm" />
        <PageLoader label={`Restoring ${BRAND_NAME} session...`} />
      </div>
    );
  }

  if (!isAuthenticated) {
    const requestedPath = `${location.pathname}${location.search}${location.hash}`;
    return <Navigate to="/login" replace state={{ from: requestedPath }} />;
  }

  return <Outlet />;
}
