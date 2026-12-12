import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Building2, ExternalLink, Pencil, Plus, Search } from 'lucide-react';
import { z } from 'zod';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { CardGridSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { companiesApi } from '@/lib/api/companies.api';
import { ApiClientError } from '@/lib/api-client';
import { getIndustryOptionsWithCurrent } from '@/lib/form-constants';
import type { CompanySummary, PaginationMeta } from '@/types/api';

const companyFormSchema = z.object({
  name: z.string().trim().min(2, 'Company name must be at least 2 characters'),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .optional()
    .refine(
      (v) => !v || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v),
      'Slug may contain only lowercase letters, numbers, and hyphens'
    ),
  industry: z.string().trim().min(2, 'Industry must be at least 2 characters'),
  description: z.string().trim().min(10, 'Description must be at least 10 characters'),
  website: z
    .string()
    .trim()
    .optional()
    .refine(
      (v) => !v || v.startsWith('https://') || v.startsWith('http://'),
      'Website must start with http:// or https://'
    ),
});

export function CompaniesPage() {
  const { refreshProfile } = useAuth();
  const toast = useToast();

  const [companies, setCompanies] = useState<CompanySummary[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [industryFilter, setIndustryFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CompanySummary | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [industry, setIndustry] = useState('');
  const [description, setDescription] = useState('');
  const [website, setWebsite] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const debouncedSearch = useDebouncedValue(search, 250);
  const debouncedIndustryFilter = useDebouncedValue(industryFilter, 250);
  const abortRef = useRef<AbortController | null>(null);

  const fetchCompanies = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await companiesApi.list(
        {
          page,
          limit: 9,
          search: debouncedSearch.trim() || undefined,
          industry: debouncedIndustryFilter.trim() || undefined,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setCompanies(res.companies);
      setMeta(res.meta);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load companies.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [page, debouncedSearch, debouncedIndustryFilter]);

  useEffect(() => {
    void fetchCompanies();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchCompanies]);

  function openCreateModal() {
    setEditing(null);
    setName('');
    setSlug('');
    setIndustry('');
    setDescription('');
    setWebsite('');
    setFormErrors({});
    setModalOpen(true);
  }

  function openEditModal(company: CompanySummary) {
    setEditing(company);
    setName(company.name);
    setSlug(company.slug);
    setIndustry(company.industry);
    setDescription(company.description ?? '');
    setWebsite(company.website ?? '');
    setFormErrors({});
    setModalOpen(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormErrors({});

    const parsed = companyFormSchema.safeParse({
      name,
      slug: slug || undefined,
      industry,
      description,
      website: website || undefined,
    });

    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? 'form');
        if (!errs[key]) errs[key] = issue.message;
      }
      setFormErrors(errs);
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await companiesApi.update(editing.id, {
          name: parsed.data.name,
          slug: parsed.data.slug || undefined,
          industry: parsed.data.industry,
          description: parsed.data.description,
          website: parsed.data.website || null,
        });
        toast.success('Company updated', `${parsed.data.name} has been saved.`);
      } else {
        await companiesApi.create({
          name: parsed.data.name,
          slug: parsed.data.slug || undefined,
          industry: parsed.data.industry,
          description: parsed.data.description,
          website: parsed.data.website || undefined,
        });
        toast.success('Company created', `${parsed.data.name} is ready for AI agents.`);
      }
      setModalOpen(false);
      await Promise.all([fetchCompanies(), refreshProfile()]);
    } catch (err) {
      toast.error(
        'Save failed',
        err instanceof ApiClientError ? err.message : 'Unable to save company.'
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Your Companies</h2>
          <p className="text-xs text-slate-500">
            Manage company workspaces and deploy specialized AI agents under each organization.
          </p>
        </div>
        <Button onClick={openCreateModal}>
          <Plus className="h-4 w-4" />
          New Company
        </Button>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search companies by name or description..."
              aria-label="Search companies"
              className="block w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>
          <input
            type="text"
            value={industryFilter}
            onChange={(e) => {
              setIndustryFilter(e.target.value);
              setPage(1);
            }}
            placeholder="Filter by industry (e.g. Fintech, Cloud)..."
            aria-label="Filter by industry"
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          />
        </div>
      </Card>

      {error && <ErrorBanner message={error} onRetry={fetchCompanies} />}

      {loading ? (
        <CardGridSkeleton count={6} label="Loading companies..." />
      ) : companies.length === 0 ? (
        <EmptyState
          icon={<Building2 className="h-5 w-5" />}
          title="No companies found"
          description="Create a company profile to represent your organization and attach AI agents."
          action={<Button onClick={openCreateModal}>Create Company</Button>}
        />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {companies.map((company) => (
              <Card key={company.id} className="flex flex-col justify-between p-5">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        to={`/companies/${company.id}`}
                        className="truncate text-sm font-semibold text-slate-900 hover:text-indigo-600"
                      >
                        {company.name}
                      </Link>
                      <p className="mt-0.5 text-xs text-slate-500">/{company.slug}</p>
                    </div>
                    <Badge tone="indigo">{company.industry}</Badge>
                  </div>
                  <p className="mt-3 line-clamp-3 text-xs text-slate-600">
                    {company.description}
                  </p>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                  <span className="text-xs text-slate-500 tabular-nums">
                    {company._count?.agents ?? 0} AI agent
                    {(company._count?.agents ?? 0) === 1 ? '' : 's'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {company.website && (
                      <a
                        href={company.website}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Visit ${company.name} website`}
                        className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditModal(company)}
                      aria-label={`Edit ${company.name}`}
                      className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <Link
                      to={`/companies/${company.id}`}
                      className="rounded-md bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                    >
                      Details
                    </Link>
                  </div>
                </div>
              </Card>
            ))}
          </div>
          <Pagination meta={meta} onPageChange={setPage} />
        </>
      )}

      <Modal
        open={modalOpen}
        title={editing ? 'Edit Company' : 'Create New Company'}
        description={
          editing
            ? 'Update organization details for your company workspace.'
            : 'Add a new company profile to deploy dedicated AI agents.'
        }
        onClose={() => setModalOpen(false)}
      >
        <form onSubmit={handleSave} className="space-y-4" noValidate>
          <div>
            <FormLabel htmlFor="comp-name" required>
              Company Name
            </FormLabel>
            <input
              id="comp-name"
              name="companyName"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter your company name"
              aria-invalid={Boolean(formErrors.name)}
              className={getInputClass(Boolean(formErrors.name))}
            />
            {formErrors.name && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.name}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="comp-slug" optional>
                Company Slug
              </FormLabel>
              <input
                id="comp-slug"
                name="slug"
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder="Enter a URL-friendly slug"
                aria-invalid={Boolean(formErrors.slug)}
                className={getInputClass(Boolean(formErrors.slug))}
              />
              {formErrors.slug && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.slug}
                </p>
              )}
            </div>
            <div>
              <FormLabel htmlFor="comp-industry" required>
                Industry
              </FormLabel>
              <select
                id="comp-industry"
                name="industry"
                required
                value={industry}
                onChange={(e) => setIndustry(e.target.value)}
                aria-invalid={Boolean(formErrors.industry)}
                className={getInputClass(Boolean(formErrors.industry))}
              >
                <option value="">Select your industry</option>
                {getIndustryOptionsWithCurrent(industry).map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
              {formErrors.industry && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.industry}
                </p>
              )}
            </div>
          </div>

          <div>
            <FormLabel htmlFor="comp-desc" required>
              Company Description
            </FormLabel>
            <textarea
              id="comp-desc"
              name="description"
              required
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Describe your company's services and AI capabilities"
              aria-invalid={Boolean(formErrors.description)}
              className={getInputClass(Boolean(formErrors.description))}
            />
            {formErrors.description && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.description}
              </p>
            )}
          </div>

          <div>
            <FormLabel htmlFor="comp-web" optional>
              Company Website
            </FormLabel>
            <input
              id="comp-web"
              name="website"
              type="url"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder="https://www.example.com"
              aria-invalid={Boolean(formErrors.website)}
              className={getInputClass(Boolean(formErrors.website))}
            />
            {formErrors.website && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.website}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={saving}>
              {editing ? 'Save Changes' : 'Create Company'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
