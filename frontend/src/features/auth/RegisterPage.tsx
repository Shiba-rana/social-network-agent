import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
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
import { INDUSTRY_OPTIONS } from '@/lib/form-constants';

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

  useEffect(() => {
    document.title = `Create Workspace | ${BRAND_NAME}`;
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
      toast.success('Workspace created', `Welcome to ${BRAND_NAME}!`);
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
          <BrandLogo size="hero" />
          <p className="mt-3 text-xs font-semibold tracking-widest text-indigo-400 uppercase">
            {BRAND_NAME}
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-white">
            Create your {BRAND_NAME} workspace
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
                  <FormLabel htmlFor="reg-fullname" required>
                    Full Name
                  </FormLabel>
                  <input
                    id="reg-fullname"
                    name="fullName"
                    type="text"
                    required
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Enter your full name"
                    aria-invalid={Boolean(fieldErrors.fullName)}
                    className={getInputClass(Boolean(fieldErrors.fullName))}
                  />
                  {fieldErrors.fullName && (
                    <p role="alert" className="mt-1 text-xs text-rose-600">
                      {fieldErrors.fullName}
                    </p>
                  )}
                </div>
                <div>
                  <FormLabel htmlFor="reg-email" required>
                    Work Email
                  </FormLabel>
                  <input
                    id="reg-email"
                    name="email"
                    type="email"
                    required
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Enter your work email address"
                    aria-invalid={Boolean(fieldErrors.email)}
                    className={getInputClass(Boolean(fieldErrors.email))}
                  />
                  {fieldErrors.email && (
                    <p role="alert" className="mt-1 text-xs text-rose-600">
                      {fieldErrors.email}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <FormLabel htmlFor="reg-password" required>
                  Password
                </FormLabel>
                <PasswordInput
                  id="reg-password"
                  name="password"
                  required
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  hasError={Boolean(fieldErrors.password)}
                  aria-invalid={Boolean(fieldErrors.password)}
                  aria-describedby="reg-password-hint"
                />
                <p id="reg-password-hint" className="mt-1 text-[11px] text-slate-500">
                  Use at least 8 characters including uppercase, lowercase, and a number.
                </p>
                {fieldErrors.password && (
                  <p role="alert" className="mt-1 text-xs text-rose-600">
                    {fieldErrors.password}
                  </p>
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
                  <FormLabel htmlFor="reg-company-name" required>
                    Company Name
                  </FormLabel>
                  <input
                    id="reg-company-name"
                    name="companyName"
                    type="text"
                    required
                    autoComplete="organization"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Enter your company name"
                    aria-invalid={Boolean(fieldErrors.companyName)}
                    className={getInputClass(Boolean(fieldErrors.companyName))}
                  />
                  {fieldErrors.companyName && (
                    <p role="alert" className="mt-1 text-xs text-rose-600">
                      {fieldErrors.companyName}
                    </p>
                  )}
                </div>

                <div>
                  <FormLabel htmlFor="reg-industry" required>
                    Industry
                  </FormLabel>
                  <select
                    id="reg-industry"
                    name="industry"
                    required
                    value={industry}
                    onChange={(e) => setIndustry(e.target.value)}
                    aria-invalid={Boolean(fieldErrors.industry)}
                    className={getInputClass(Boolean(fieldErrors.industry))}
                  >
                    <option value="">Select your industry</option>
                    {INDUSTRY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                  {fieldErrors.industry && (
                    <p role="alert" className="mt-1 text-xs text-rose-600">
                      {fieldErrors.industry}
                    </p>
                  )}
                </div>
              </div>

              <div>
                <FormLabel htmlFor="reg-description" required>
                  Company Description
                </FormLabel>
                <textarea
                  id="reg-description"
                  name="description"
                  required
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe your company's services and AI capabilities"
                  aria-invalid={Boolean(fieldErrors.description)}
                  className={getInputClass(Boolean(fieldErrors.description))}
                />
                {fieldErrors.description && (
                  <p role="alert" className="mt-1 text-xs text-rose-600">
                    {fieldErrors.description}
                  </p>
                )}
              </div>

              <div>
                <FormLabel htmlFor="reg-website" optional>
                  Company Website
                </FormLabel>
                <input
                  id="reg-website"
                  name="website"
                  type="url"
                  autoComplete="url"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://www.example.com"
                  aria-invalid={Boolean(fieldErrors.website)}
                  className={getInputClass(Boolean(fieldErrors.website))}
                />
                {fieldErrors.website && (
                  <p role="alert" className="mt-1 text-xs text-rose-600">
                    {fieldErrors.website}
                  </p>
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
