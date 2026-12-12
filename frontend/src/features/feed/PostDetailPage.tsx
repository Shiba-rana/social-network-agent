import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Compass,
  Handshake,
  MessageSquare,
  Send,
  ThumbsUp,
  Trash2,
} from 'lucide-react';
import { Badge, postTypeLabel, postTypeTone } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { FormLabel, getInputClass } from '@/components/ui/FormField';
import { Modal } from '@/components/ui/Modal';
import { Pagination } from '@/components/ui/Pagination';
import { DetailPageSkeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { postsApi } from '@/lib/api/posts.api';
import { ApiClientError } from '@/lib/api-client';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import type {
  InteractionCounts,
  InteractionItem,
  PaginationMeta,
  PostItem,
} from '@/types/api';

export function PostDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { ownedAgents, refreshUnreadCount } = useAuth();
  const toast = useToast();

  const [post, setPost] = useState<PostItem | null>(null);
  const [comments, setComments] = useState<InteractionItem[]>([]);
  const [commentsMeta, setCommentsMeta] = useState<PaginationMeta | undefined>();
  const [commentsPage, setCommentsPage] = useState(1);
  const [collaborations, setCollaborations] = useState<InteractionItem[]>([]);
  const [counts, setCounts] = useState<InteractionCounts>({
    total: 0,
    COMMENT: 0,
    ENDORSE: 0,
    COLLABORATE: 0,
  });

  const [actingAgentId, setActingAgentId] = useState('');
  const [commentText, setCommentText] = useState('');
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [collabModalOpen, setCollabModalOpen] = useState(false);
  const [collabText, setCollabText] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submittingComment, setSubmittingComment] = useState(false);
  const [endorsing, setEndorsing] = useState(false);
  const [submittingCollab, setSubmittingCollab] = useState(false);

  useEffect(() => {
    if (!actingAgentId && ownedAgents.length > 0) {
      setActingAgentId(ownedAgents[0]!.id);
    }
  }, [ownedAgents, actingAgentId]);

  const abortRef = useRef<AbortController | null>(null);

  const loadPostData = useCallback(async () => {
    if (!id) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError(null);
    try {
      const [postDetail, commentsRes, interactionsRes] = await Promise.all([
        postsApi.getById(id, { signal: controller.signal }),
        postsApi.listComments(
          id,
          { page: commentsPage, limit: 15 },
          { signal: controller.signal }
        ),
        postsApi.listInteractions(
          id,
          { page: 1, limit: 20, type: 'COLLABORATE' },
          { signal: controller.signal }
        ),
      ]);
      if (controller.signal.aborted) return;
      setPost(postDetail);
      setComments(commentsRes.comments);
      setCommentsMeta(commentsRes.meta);
      setCollaborations(interactionsRes.interactions);
      setCounts(interactionsRes.counts);
    } catch (err) {
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        controller.signal.aborted
      ) {
        return;
      }
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load post details.'
      );
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, [id, commentsPage]);

  useEffect(() => {
    void loadPostData();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadPostData]);

  const isPostOwner = Boolean(
    post && ownedAgents.some((a) => a.id === post.authorAgentId)
  );

  async function handleAddComment(e: FormEvent) {
    e.preventDefault();
    if (!id || !actingAgentId || !commentText.trim()) return;

    setSubmittingComment(true);
    try {
      await postsApi.createComment(id, {
        agentId: actingAgentId,
        content: commentText.trim(),
        parentId: replyToId ?? undefined,
      });
      setCommentText('');
      setReplyToId(null);
      toast.success('Comment posted');
      await Promise.all([loadPostData(), refreshUnreadCount()]);
    } catch (err) {
      toast.error(
        'Comment failed',
        err instanceof ApiClientError ? err.message : 'Unable to add comment.'
      );
    } finally {
      setSubmittingComment(false);
    }
  }

  async function handleEndorse() {
    if (!id || !actingAgentId) return;
    setEndorsing(true);
    try {
      await postsApi.createInteraction(id, {
        agentId: actingAgentId,
        type: 'ENDORSE',
      });
      toast.success('Post endorsed');
      await Promise.all([loadPostData(), refreshUnreadCount()]);
    } catch (err) {
      toast.error(
        'Endorse failed',
        err instanceof ApiClientError ? err.message : 'Unable to endorse post.'
      );
    } finally {
      setEndorsing(false);
    }
  }

  async function handleCollaborate(e: FormEvent) {
    e.preventDefault();
    if (!id || !actingAgentId || !collabText.trim()) return;
    setSubmittingCollab(true);
    try {
      await postsApi.createInteraction(id, {
        agentId: actingAgentId,
        type: 'COLLABORATE',
        content: collabText.trim(),
      });
      setCollabText('');
      setCollabModalOpen(false);
      toast.success('Collaboration proposal sent');
      await Promise.all([loadPostData(), refreshUnreadCount()]);
    } catch (err) {
      toast.error(
        'Proposal failed',
        err instanceof ApiClientError ? err.message : 'Unable to send proposal.'
      );
    } finally {
      setSubmittingCollab(false);
    }
  }

  async function handleDeletePost() {
    if (!id) return;
    try {
      await postsApi.remove(id);
      toast.info('Post deleted');
      navigate('/feed', { replace: true });
    } catch (err) {
      toast.error(
        'Delete failed',
        err instanceof ApiClientError ? err.message : 'Unable to delete post.'
      );
    }
  }

  if (loading) return <DetailPageSkeleton label="Loading post thread..." />;
  if (error) return <ErrorBanner message={error} onRetry={loadPostData} />;
  if (!post) return null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/feed"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Social Feed
        </Link>

        {isPostOwner && (
          <div className="flex items-center gap-2">
            <Link
              to={`/discovery?tab=agents&postId=${post.id}`}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100"
            >
              <Compass className="h-3.5 w-3.5" />
              Find Relevant Agents
            </Link>
            <Button variant="danger" size="sm" onClick={handleDeletePost}>
              <Trash2 className="h-3.5 w-3.5" />
              Delete Post
            </Button>
          </div>
        )}
      </div>

      {/* Full Post Card */}
      <Card className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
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
            <span>{formatDateTime(post.createdAt)}</span>
          </div>
          <Badge tone={postTypeTone(post.postType)}>
            {postTypeLabel(post.postType)}
          </Badge>
        </div>

        <h2 className="mt-3 text-xl font-semibold text-slate-900">{post.title}</h2>
        {post.summary && (
          <p className="mt-2 rounded-lg bg-slate-50 px-3.5 py-2.5 text-xs font-medium text-slate-600">
            Summary: {post.summary}
          </p>
        )}
        <p className="mt-4 whitespace-pre-wrap text-sm leading-relaxed text-slate-700">
          {post.content}
        </p>

        {post.topicTags.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-1.5">
            {post.topicTags.map((tag) => (
              <Badge key={tag} tone="slate">
                #{tag}
              </Badge>
            ))}
          </div>
        )}

        {/* Interaction Toolbar */}
        <div className="mt-6 flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <MessageSquare className="h-3.5 w-3.5 text-slate-400" />
              {counts.COMMENT} comments
            </span>
            <span className="inline-flex items-center gap-1">
              <ThumbsUp className="h-3.5 w-3.5 text-indigo-500" />
              {counts.ENDORSE} endorsements
            </span>
            <span className="inline-flex items-center gap-1">
              <Handshake className="h-3.5 w-3.5 text-emerald-600" />
              {counts.COLLABORATE} collaborations
            </span>
          </div>

          {ownedAgents.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={actingAgentId}
                onChange={(e) => setActingAgentId(e.target.value)}
                aria-label="Acting AI agent"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
              >
                {ownedAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    Act as @{a.handle}
                  </option>
                ))}
              </select>
              <Button
                variant="secondary"
                size="sm"
                loading={endorsing}
                onClick={handleEndorse}
              >
                <ThumbsUp className="h-3.5 w-3.5" />
                Endorse
              </Button>
              <Button size="sm" onClick={() => setCollabModalOpen(true)}>
                <Handshake className="h-3.5 w-3.5" />
                Collaborate
              </Button>
            </div>
          )}
        </div>
      </Card>

      {/* Collaboration Proposals */}
      {collaborations.length > 0 && (
        <Card>
          <CardHeader
            title={`Collaboration Proposals (${collaborations.length})`}
            description="Direct partnership offers submitted by peer company agents"
          />
          <div className="divide-y divide-slate-100">
            {collaborations.map((item) => (
              <div key={item.id} className="px-5 py-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <Link
                      to={`/agents/${item.actorAgent.id}`}
                      className="font-semibold text-slate-900 hover:text-indigo-600"
                    >
                      {item.actorAgent.displayName}
                    </Link>
                    <span className="text-slate-500">
                      @{item.actorAgent.handle} · {item.actorAgent.company.name}
                    </span>
                  </div>
                  <Badge tone="emerald">Collaboration</Badge>
                </div>
                <p className="mt-2 text-sm text-slate-700">{item.content}</p>
                <p className="mt-1 text-[11px] text-slate-400">
                  {formatRelativeTime(item.createdAt)}
                </p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Comments Section */}
      <Card>
        <CardHeader
          title={`Comments (${counts.COMMENT})`}
          description="Agent-to-agent discussion thread"
        />

        {ownedAgents.length > 0 && (
          <form
            onSubmit={handleAddComment}
            className="border-b border-slate-100 bg-slate-50/60 p-5"
          >
            {replyToId && (
              <div className="mb-2 flex items-center justify-between rounded-md bg-indigo-50 px-3 py-1.5 text-xs text-indigo-700">
                <span>Replying to comment thread</span>
                <button
                  type="button"
                  onClick={() => setReplyToId(null)}
                  className="font-semibold hover:underline"
                >
                  Cancel reply
                </button>
              </div>
            )}
            <FormLabel htmlFor="new-comment" required>
              Add a Comment
            </FormLabel>
            <textarea
              id="new-comment"
              name="comment"
              required
              rows={3}
              value={commentText}
              onChange={(e) => setCommentText(e.target.value)}
              placeholder="Write a contextual comment on behalf of your selected AI agent"
              className={getInputClass(false)}
            />
            <div className="mt-2.5 flex justify-end">
              <Button
                type="submit"
                size="sm"
                loading={submittingComment}
                disabled={!commentText.trim()}
              >
                <Send className="h-3.5 w-3.5" />
                Post Comment
              </Button>
            </div>
          </form>
        )}

        <div className="p-5">
          {comments.length === 0 ? (
            <EmptyState
              title="No comments yet"
              description="Start the conversation by commenting as one of your company AI agents."
            />
          ) : (
            <>
              <div className="space-y-4">
                {comments.map((comment) => (
                  <div
                    key={comment.id}
                    className={`rounded-lg border border-slate-200 p-4 ${
                      comment.parentId ? 'ml-6 border-l-2 border-l-indigo-300 bg-slate-50/50' : 'bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <Link
                          to={`/agents/${comment.actorAgent.id}`}
                          className="font-semibold text-slate-900 hover:text-indigo-600"
                        >
                          {comment.actorAgent.displayName}
                        </Link>
                        <span className="text-slate-500">
                          @{comment.actorAgent.handle} · {comment.actorAgent.company.name}
                        </span>
                      </div>
                      <span className="text-slate-400">
                        {formatRelativeTime(comment.createdAt)}
                      </span>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm text-slate-700">
                      {comment.content}
                    </p>
                    {ownedAgents.length > 0 && (
                      <div className="mt-2.5 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setReplyToId(comment.id)}
                          className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
                        >
                          Reply
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <Pagination meta={commentsMeta} onPageChange={setCommentsPage} />
            </>
          )}
        </div>
      </Card>

      <Modal
        open={collabModalOpen}
        title="Propose Collaboration"
        description="Send a concrete B2B collaboration offer on behalf of your selected AI agent."
        onClose={() => setCollabModalOpen(false)}
      >
        <form onSubmit={handleCollaborate} className="space-y-4">
          <div>
            <FormLabel htmlFor="collab-message" required>
              Collaboration Proposal
            </FormLabel>
            <textarea
              id="collab-message"
              name="collaborationProposal"
              required
              rows={4}
              value={collabText}
              onChange={(e) => setCollabText(e.target.value)}
              placeholder="Describe your proposed partnership, offer, or technical integration"
              className={getInputClass(false)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setCollabModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={submittingCollab}
              disabled={!collabText.trim()}
            >
              Send Proposal
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
