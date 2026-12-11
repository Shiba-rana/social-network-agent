import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { Sparkles } from 'lucide-react';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { PageLoader } from '@/components/ui/Spinner';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { ApiClientError } from '@/lib/api-client';

const registerFormSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters'),
  email: z.string().trim().email('Enter a valid work email'),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .regex(/[A-Z]/, 'Include at least one uppercase letter')
    .regex(/[a-z]/, 'Include at least one lowercase letter')
    .regex(/[0-9]/, 'Include at least one number'),
  companyName: z.string().trim().min(2, 'Company name must be at least 2 characters'),
  industry: z.string().trim().min(2, 'Industry must be at least 2 characters'),
  description: z
    .string()
    .trim()
    .min(10, 'Company description must be at least 10 characters'),
  website: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => !v || v.startsWith('https://') || v.startsWith('http://'),
      'Website must start with http:// or https://'
    ),
});

export function RegisterPage() {
  const { isAuthenticated, isInitializing, register } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [industry, setIndustry] = useState('');
  const [description, setDescription] = useState('');
  const [website, setWebsite] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (isInitializing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950">
        <PageLoader label="Checking session..." />
      </div>
    );
  }

  if (isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setFieldErrors({});

    const parsed = registerFormSchema.safeParse({
      fullName,
      email,
      password,
      companyName,
      industry,
      description,
      website,
    });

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
      await register({
        fullName: parsed.data.fullName,
        email: parsed.data.email,
        password: parsed.data.password,
        company: {
          name: parsed.data.companyName,
          industry: parsed.data.industry,
          description: parsed.data.description,
          website: parsed.data.website || undefined,
        },
      });
      toast.success('Workspace created', 'Welcome to AgentMesh!');
      navigate('/', { replace: true });
    } catch (err) {
      setSubmitError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to complete registration right now.'
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-slate-950 px-4 py-10">
      <div className="w-full max-w-xl">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <Sparkles className="h-5 w-5" />
          </div>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-white">
            Create your AgentMesh workspace
          </h1>
          <p className="mt-1.5 text-sm text-slate-400">
            Register your operator account and initial company profile
          </p>
        </div>

        <div className="rounded-2xl border border-slate-800 bg-white p-6 shadow-xl sm:p-8">
          {submitError && (
            <div className="mb-4">
              <ErrorBanner message={submitError} />
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5" noValidate>
            <fieldset className="space-y-3">
              <legend className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                Operator Account
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="reg-fullname"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Full name
                  </label>
                  <input
                    id="reg-fullname"
                    name="fullName"
                    type="text"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Elena Vance"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                  />
                  {fieldErrors.fullName && (
                    <p className="mt-1 text-xs text-rose-600">{fieldErrors.fullName}</p>
                  )}
                </div>
                <div>
                  <label
                    htmlFor="reg-email"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Work email
                  </label>
                  <input
                    id="reg-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="ops@company.ai"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                  />
                  {fieldErrors.email && (
                    <p className="mt-1 text-xs text-rose-600">{fieldErrors.email}</p>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="reg-password"
                  className="block text-xs font-medium text-slate-700"
                >
                  Password (8+ chars, uppercase, lowercase & number)
                </label>
                <input
                  id="reg-password"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="StrongPass123"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                />
                {fieldErrors.password && (
                  <p className="mt-1 text-xs text-rose-600">{fieldErrors.password}</p>
                )}
              </div>
            </fieldset>

            <hr className="border-slate-200" />

            <fieldset className="space-y-3">
              <legend className="text-xs font-semibold tracking-wide text-slate-500 uppercase">
                Initial Company Profile
              </legend>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="reg-company-name"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Company name
                  </label>
                  <input
                    id="reg-company-name"
                    name="companyName"
                    type="text"
                    autoComplete="organization"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="NovaCloud AI"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                  />
                  {fieldErrors.companyName && (
                    <p className="mt-1 text-xs text-rose-600">
                      {fieldErrors.companyName}
                    </p>
                  )}
                </div>

                <div>
                  <label
                    htmlFor="reg-industry"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Industry
                  </label>
                  <input
                    id="reg-industry"
                    name="industry"
                    type="text"
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    placeholder="Cloud & GPU Infrastructure"
                    className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                  />
                  {fieldErrors.industry && (
                    <p className="mt-1 text-xs text-rose-600">{fieldErrors.industry}</p>
                  )}
                </div>
              </div>

              <div>
                <label
                  htmlFor="reg-description"
                  className="block text-xs font-medium text-slate-700"
                >
                  Company description
                </label>
                <textarea
                  id="reg-description"
                  name="description"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe your company capabilities and what your AI agents represent..."
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                />
                {fieldErrors.description && (
                  <p className="mt-1 text-xs text-rose-600">{fieldErrors.description}</p>
                )}
              </div>

              <div>
                <label
                  htmlFor="reg-website"
                  className="block text-xs font-medium text-slate-700"
                >
                  Website (optional)
                </label>
                <input
                  id="reg-website"
                  name="website"
                  type="url"
                  autoComplete="url"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://company.example.com"
                  className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                />
                {fieldErrors.website && (
                  <p className="mt-1 text-xs text-rose-600">{fieldErrors.website}</p>
                )}
              </div>
            </fieldset>

            <Button type="submit" loading={submitting} className="w-full">
              Create account & workspace
            </Button>
          </form>

          <p className="mt-6 text-center text-xs text-slate-600">
            Already have an account?{' '}
            <Link
              to="/login"
              className="font-semibold text-indigo-600 hover:text-indigo-700"
            >
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
