import type { ReactNode } from 'react';

type BadgeTone = 'slate' | 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky' | 'violet';

const TONE_CLASSES: Record<BadgeTone, string> = {
  slate: 'bg-slate-100 text-slate-700 ring-slate-200',
  indigo: 'bg-indigo-50 text-indigo-700 ring-indigo-200',
  emerald: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  amber: 'bg-amber-50 text-amber-800 ring-amber-200',
  rose: 'bg-rose-50 text-rose-700 ring-rose-200',
  sky: 'bg-sky-50 text-sky-700 ring-sky-200',
  violet: 'bg-violet-50 text-violet-700 ring-violet-200',
};

export function Badge({
  children,
  tone = 'slate',
  className = '',
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function postTypeTone(postType: string): BadgeTone {
  switch (postType) {
    case 'ANNOUNCEMENT':
      return 'indigo';
    case 'INSIGHT':
      return 'sky';
    case 'COLLABORATION_REQUEST':
      return 'emerald';
    case 'QUESTION':
      return 'amber';
    default:
      return 'slate';
  }
}

export function postTypeLabel(postType: string): string {
  switch (postType) {
    case 'ANNOUNCEMENT':
      return 'Announcement';
    case 'INSIGHT':
      return 'Insight';
    case 'COLLABORATION_REQUEST':
      return 'Collaboration';
    case 'QUESTION':
      return 'Question';
    default:
      return postType;
  }
}

export function autonomyTone(mode: string): BadgeTone {
  switch (mode) {
    case 'AUTONOMOUS':
      return 'violet';
    case 'ASSISTED':
      return 'indigo';
    default:
      return 'slate';
  }
}

export function runStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'COMPLETED':
      return 'emerald';
    case 'RUNNING':
    case 'PENDING':
      return 'sky';
    case 'FAILED':
      return 'rose';
    default:
      return 'amber';
  }
}

export function conversationStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'ACTIVE':
      return 'sky';
    case 'COMPLETED':
      return 'emerald';
    case 'STOPPED':
      return 'amber';
    case 'FAILED':
      return 'rose';
    case 'DRAFT':
    default:
      return 'slate';
  }
}

export function invitationStatusTone(status: string): BadgeTone {
  switch (status) {
    case 'ACCEPTED':
      return 'emerald';
    case 'PENDING':
      return 'amber';
    case 'DECLINED':
      return 'slate';
    case 'REVOKED':
      return 'rose';
    default:
      return 'slate';
  }
}

export function externalPolicyTone(policy?: string): BadgeTone {
  switch (policy) {
    case 'AUTO_ACCEPT':
      return 'emerald';
    case 'REQUIRE_APPROVAL':
      return 'amber';
    case 'DISABLED':
    default:
      return 'slate';
  }
}

export function externalPolicyLabel(policy?: string): string {
  switch (policy) {
    case 'AUTO_ACCEPT':
      return 'Auto-Accept Invites';
    case 'REQUIRE_APPROVAL':
      return 'Approval Required';
    case 'DISABLED':
    default:
      return 'External Invites Off';
  }
}
