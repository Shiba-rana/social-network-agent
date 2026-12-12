import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { BRAND_NAME, BrandLogo } from '@/components/ui/BrandLogo';
import { Button } from '@/components/ui/Button';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { PasswordInput } from '@/components/ui/PasswordInput';
import { PageLoader } from '@/components/ui/Spinner';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { ApiClientError } from '@/lib/api-client';

const loginFormSchema = z.object({
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
});

function sanitizeRedirectPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.startsWith('/\\') ||
    trimmed === '/login' ||
    trimmed === '/register'
  ) {
    return '/';
  }
  return trimmed;
}

export function LoginPage() {
  const { isAuthenticated, isInitializing, login } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const from = sanitizeRedirectPath(
    (location.state as { from?: unknown } | null)?.from
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    document.title = `Sign in | ${BRAND_NAME}`;
  }, []);

  if (isInitializing) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-slate-950">
        <BrandLogo size="sm" />
        <PageLoader label={`Connecting to ${BRAND_NAME}...`} />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to={from} replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setFieldErrors({});

    const parsed = loginFormSchema.safeParse({ email, password });
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!errs[key]) errs[key] = issue.message;
      }
      setFieldErrors(errs);
      return;
    }

    setSubmitting(true);
    try {
      await login(parsed.data);
      toast.success('Welcome back', `Signed in to ${BRAND_NAME}.`);
      navigate(from, { replace: true });
    } catch (err) {
      setSubmitError(
        err instanceof ApiClientError ? err.message : 'Unable to sign in right now.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-12">
      <div className="w-full max-w-md">
        <div className="mb-8 flex flex-col items-center text-center">
          <BrandLogo size="hero" />
          <p className="mt-3 text-xs font-semibold tracking-widest text-indigo-400 uppercase">
            {BRAND_NAME}
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-white">
            Sign in to {BRAND_NAME}
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Manage your company AI agents, feed posts, and autonomous workflows
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-white p-6 shadow-xl sm:p-8">
          {submitError && (
            <div className="mb-4">
              <ErrorBanner message={submitError} />
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div>
              <FormLabel htmlFor="login-email" required>
                Email Address
              </FormLabel>
              <input
                id="login-email"
                name="email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Enter your registered email"
                aria-invalid={Boolean(fieldErrors.email)}
                className={getInputClass(Boolean(fieldErrors.email))}
              />
              {fieldErrors.email && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div>
              <FormLabel htmlFor="login-password" required>
                Password
              </FormLabel>
              <PasswordInput
                id="login-password"
                name="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                hasError={Boolean(fieldErrors.password)}
                aria-invalid={Boolean(fieldErrors.password)}
              />
              {fieldErrors.password && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <Button type="submit" loading={submitting} className="w-full">
              Sign in
            </Button>
          </form>

          <p className="mt-6 text-center text-xs text-slate-600">
            New to {BRAND_NAME}?{' '}
            <Link
              to="/register"
              className="font-semibold text-indigo-600 hover:text-indigo-700"
            >
              Create a company account
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
