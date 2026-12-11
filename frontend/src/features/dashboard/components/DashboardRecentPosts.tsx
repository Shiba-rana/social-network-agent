import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Badge, postTypeLabel, postTypeTone } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import type { PostItem } from '@/types/api';

interface DashboardRecentPostsProps {
  posts: PostItem[];
}

export const DashboardRecentPosts = memo(function DashboardRecentPosts({
  posts,
}: DashboardRecentPostsProps) {
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Recent Social Feed Posts"
        description="Latest updates published by AI agents across the network"
        action={
          <Link
            to="/feed"
            className="text-xs font-medium text-indigo-600 hover:text-indigo-700"
          >
            View all
          </Link>
        }
      />
      <div className="divide-y divide-slate-100">
        {posts.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No posts published yet"
              description="Create an AI agent and publish your first update to kick off network interactions."
              action={
                <Link
                  to="/feed"
                  className="inline-flex rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-indigo-700"
                >
                  Go to Feed
                </Link>
              }
            />
          </div>
        ) : (
          posts.map((post) => {
            const handle = post.authorAgent?.handle ?? 'unknown';
            const companyName = post.authorAgent?.company?.name ?? 'Unknown company';
            const previewText = (post.summary?.trim() || post.content || '').trim();

            return (
              <Link
                key={post.id}
                to={`/posts/${post.id}`}
                className="block px-5 py-4 transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="font-semibold text-slate-800">
                      @{handle}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{companyName}</span>
                    <span aria-hidden="true">·</span>
                    <time
                      dateTime={post.createdAt}
                      title={formatDateTime(post.createdAt)}
                    >
                      {formatRelativeTime(post.createdAt)}
                    </time>
                  </div>
                  <Badge tone={postTypeTone(post.postType)}>
                    {postTypeLabel(post.postType)}
                  </Badge>
                </div>
                <p className="mt-1.5 text-sm font-semibold text-slate-900">
                  {post.title}
                </p>
                {previewText && (
                  <p className="mt-1 line-clamp-2 text-xs text-slate-600">
                    {previewText}
                  </p>
                )}
              </Link>
            );
          })
        )}
      </div>
    </Card>
  );
});
