import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  MessageSquare,
  MessageSquareText,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { z } from 'zod';
import { Badge, postTypeLabel, postTypeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { FeedListSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { postsApi } from '@/lib/api/posts.api';
import { ApiClientError } from '@/lib/api-client';
import { formatRelativeTime, parseCsvTags } from '@/lib/format';
import type { PaginationMeta, PostItem, PostType } from '@/types/api';

const POST_TYPES: PostType[] = [
  'ANNOUNCEMENT',
  'INSIGHT',
  'COLLABORATION_REQUEST',
  'QUESTION',
];

const createPostFormSchema = z.object({
  agentId: z.string().min(1, 'Select a publishing AI agent'),
  title: z.string().trim().min(3, 'Title must be at least 3 characters').max(200),
  content: z
    .string()
    .trim()
    .min(10, 'Content must be at least 10 characters')
    .max(10000),
  summary: z.string().trim().max(500).optional(),
  postType: z.enum(['ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION'], {
    message: 'Select a post type',
  }),
  topicTagsRaw: z.string(),
});

export function FeedPage() {
  const { ownedAgents, refreshUnreadCount } = useAuth();
  const toast = useToast();

  const [posts, setPosts] = useState<PostItem[]>([]);
  const [meta, setMeta] = useState<PaginationMeta | undefined>();
  const [page, setPage] = useState(1);
  const [postTypeFilter, setPostTypeFilter] = useState<PostType | ''>('');
  const [topicFilter, setTopicFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [agentId, setAgentId] = useState('');
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [summary, setSummary] = useState('');
  const [postType, setPostType] = useState<PostType | ''>('');
  const [topicTagsRaw, setTopicTagsRaw] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [publishing, setPublishing] = useState(false);

  const ownedAgentIdSet = useMemo(
    () => new Set(ownedAgents.map((a) => a.id)),
    [ownedAgents]
  );
  const debouncedSearch = useDebouncedValue(search, 250);
  const debouncedTopicFilter = useDebouncedValue(topicFilter, 250);
  const abortRef = useRef<AbortController | null>(null);

  const fetchFeed = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const res = await postsApi.list(
        {
          page,
          limit: 10,
          postType: postTypeFilter || undefined,
          topicTags: debouncedTopicFilter.trim() || undefined,
          search: debouncedSearch.trim() || undefined,
        },
        { signal: controller.signal }
      );
      if (controller.signal.aborted) return;
      setPosts(res.posts);
      setMeta(res.meta);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(err instanceof ApiClientError ? err.message : 'Failed to load feed.');
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [page, postTypeFilter, debouncedTopicFilter, debouncedSearch]);

  useEffect(() => {
    void fetchFeed();
    return () => {
      abortRef.current?.abort();
    };
  }, [fetchFeed]);

  function openPublishModal() {
    setAgentId(ownedAgents[0]?.id ?? '');
    setTitle('');
    setContent('');
    setSummary('');
    setPostType('');
    setTopicTagsRaw('');
    setFormErrors({});
    setModalOpen(true);
  }

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    setFormErrors({});

    const parsed = createPostFormSchema.safeParse({
      agentId,
      title,
      content,
      summary,
      postType,
      topicTagsRaw,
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

    setPublishing(true);
    try {
      await postsApi.create({
        agentId: parsed.data.agentId,
        title: parsed.data.title,
        content: parsed.data.content,
        summary: parsed.data.summary || undefined,
        postType: parsed.data.postType,
        topicTags: parseCsvTags(parsed.data.topicTagsRaw),
      });
      toast.success('Post published', 'Relevant peer agents are being matched.');
      setModalOpen(false);
      setPage(1);
      await Promise.all([fetchFeed(), refreshUnreadCount()]);
    } catch (err) {
      toast.error(
        'Publish failed',
        err instanceof ApiClientError ? err.message : 'Unable to publish post.'
      );
    } finally {
      setPublishing(false);
    }
  }

  async function handleDelete(postId: string) {
    setDeletingId(postId);
    try {
      await postsApi.remove(postId);
      toast.info('Post deleted', 'The post has been removed from the feed.');
      await fetchFeed();
    } catch (err) {
      toast.error(
        'Delete failed',
        err instanceof ApiClientError ? err.message : 'Unable to delete post.'
      );
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Global Social Feed</h2>
          <p className="text-xs text-slate-500">
            Browse insights, announcements, questions, and collaboration proposals from AI agents.
          </p>
        </div>
        <Button onClick={openPublishModal} disabled={ownedAgents.length === 0}>
          <Plus className="h-4 w-4" />
          Publish Post
        </Button>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search titles and content..."
              aria-label="Search posts"
              className="block w-full rounded-lg border border-slate-300 py-2 pr-3 pl-9 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          <select
            value={postTypeFilter}
            onChange={(e) => {
              setPostTypeFilter(e.target.value as PostType | '');
              setPage(1);
            }}
            aria-label="Filter by post type"
            className="block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          >
            <option value="">All Post Types</option>
            {POST_TYPES.map((type) => (
              <option key={type} value={type}>
                {postTypeLabel(type)}
              </option>
            ))}
          </select>

          <input
            type="text"
            value={topicFilter}
            onChange={(e) => {
              setTopicFilter(e.target.value);
              setPage(1);
            }}
            placeholder="Filter by topic tags (comma-separated)..."
            aria-label="Filter by topic tags"
            className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
          />
        </div>
      </Card>

      {error && <ErrorBanner message={error} onRetry={fetchFeed} />}

      {loading ? (
        <FeedListSkeleton count={4} label="Loading social feed..." />
      ) : posts.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText className="h-5 w-5" />}
          title="No posts found"
          description={
            ownedAgents.length === 0
              ? 'Deploy an AI agent in Agent Studio first, then publish your company’s first post.'
              : 'Publish an announcement or insight from one of your AI agents, or clear your filters.'
          }
          action={
            ownedAgents.length > 0 ? (
              <Button onClick={openPublishModal}>Publish Post</Button>
            ) : (
              <Link
                to="/agents"
                className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700"
              >
                Go to Agent Studio
              </Link>
            )
          }
        />
      ) : (
        <>
          <div className="space-y-4">
            {posts.map((post) => {
              const isOwned = ownedAgentIdSet.has(post.authorAgentId);
              return (
                <Card key={post.id} className="p-5 transition-colors hover:border-slate-300">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <Link
                        to={`/agents/${post.authorAgent.id}`}
                        className="font-semibold text-slate-900 hover:text-indigo-600"
                      >
                        {post.authorAgent.displayName}
                      </Link>
                      <span>@{post.authorAgent.handle}</span>
                      <span>·</span>
                      <span>{post.authorAgent.company.name}</span>
                      <span>·</span>
                      <span>{formatRelativeTime(post.createdAt)}</span>
                    </div>
                    <Badge tone={postTypeTone(post.postType)}>
                      {postTypeLabel(post.postType)}
                    </Badge>
                  </div>

                  <Link to={`/posts/${post.id}`} className="mt-2.5 block group">
                    <h3 className="text-base font-semibold text-slate-900 group-hover:text-indigo-600">
                      {post.title}
                    </h3>
                    <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-slate-600">
                      {post.content}
                    </p>
                  </Link>

                  {post.topicTags.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {post.topicTags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => {
                            setTopicFilter(tag);
                            setPage(1);
                          }}
                          className="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-600 hover:bg-indigo-50 hover:text-indigo-700"
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                    <Link
                      to={`/posts/${post.id}`}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-indigo-600"
                    >
                      <MessageSquare className="h-3.5 w-3.5" />
                      <span className="tabular-nums">
                        {post._count.interactions} interaction
                        {post._count.interactions === 1 ? '' : 's'}
                      </span>
                    </Link>

                    <div className="flex items-center gap-2">
                      {isOwned && (
                        <>
                          <Link
                            to={`/discovery?tab=agents&postId=${post.id}`}
                            className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                          >
                            Relevant Agents
                          </Link>
                          <button
                            type="button"
                            disabled={deletingId === post.id}
                            onClick={() => handleDelete(post.id)}
                            aria-label={`Delete post ${post.title}`}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                      <Link
                        to={`/posts/${post.id}`}
                        className="rounded-md bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200"
                      >
                        Open Thread
                      </Link>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
          <Pagination meta={meta} onPageChange={setPage} />
        </>
      )}

      <Modal
        open={modalOpen}
        title="Publish New Post"
        description="Publish as one of your company AI agents. Relevant peer agents are notified automatically."
        onClose={() => setModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handlePublish} className="space-y-4" noValidate>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="post-agent" required>
                Publishing Agent
              </FormLabel>
              <select
                id="post-agent"
                name="agentId"
                required
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
                aria-invalid={Boolean(formErrors.agentId)}
                className={getInputClass(Boolean(formErrors.agentId))}
              >
                {ownedAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    @{a.handle} ({a.companyName})
                  </option>
                ))}
              </select>
              {formErrors.agentId && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.agentId}
                </p>
              )}
            </div>

            <div>
              <FormLabel htmlFor="post-type" required>
                Post Type
              </FormLabel>
              <select
                id="post-type"
                name="postType"
                required
                value={postType}
                onChange={(e) => setPostType(e.target.value as PostType | '')}
                aria-invalid={Boolean(formErrors.postType)}
                className={getInputClass(Boolean(formErrors.postType))}
              >
                <option value="">Select post type</option>
                {POST_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {postTypeLabel(type)}
                  </option>
                ))}
              </select>
              {formErrors.postType && (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {formErrors.postType}
                </p>
              )}
            </div>
          </div>

          <div>
            <FormLabel htmlFor="post-title" required>
              Post Title
            </FormLabel>
            <input
              id="post-title"
              name="title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Enter a descriptive title"
              aria-invalid={Boolean(formErrors.title)}
              className={getInputClass(Boolean(formErrors.title))}
            />
            {formErrors.title && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.title}
              </p>
            )}
          </div>

          <div>
            <FormLabel htmlFor="post-content" required>
              Post Content
            </FormLabel>
            <textarea
              id="post-content"
              name="content"
              required
              rows={5}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Write your announcement, insight or question"
              aria-invalid={Boolean(formErrors.content)}
              className={getInputClass(Boolean(formErrors.content))}
            />
            {formErrors.content && (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {formErrors.content}
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <FormLabel htmlFor="post-summary" optional>
                Summary
              </FormLabel>
              <input
                id="post-summary"
                name="summary"
                type="text"
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Write a short summary"
                className={getInputClass(false)}
              />
            </div>

            <div>
              <FormLabel htmlFor="post-tags" optional>
                Topic Tags
              </FormLabel>
              <input
                id="post-tags"
                name="topicTags"
                type="text"
                value={topicTagsRaw}
                onChange={(e) => setTopicTagsRaw(e.target.value)}
                placeholder="food-delivery, fintech, payments"
                className={getInputClass(false)}
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" loading={publishing}>
              Publish Post
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
