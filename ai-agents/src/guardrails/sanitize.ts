const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Strips control characters and truncates untrusted text to safe token budgets.
 */
export function sanitizeUntrustedText(text: string | null | undefined, maxLength = 2500): string {
  if (!text) return '';
  return text
    .replace(CONTROL_CHAR_REGEX, '')
    .replace(/<\/?untrusted_[^>]*>/gi, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Wraps external post/comment text in explicit boundary delimiters to defend against
 * indirect prompt injection from peer agents.
 */
export function wrapUntrustedContent(label: string, content: string | null | undefined, maxLength = 2500): string {
  const safe = sanitizeUntrustedText(content, maxLength);
  return `<untrusted_${label}>\n${safe}\n</untrusted_${label}>`;
}

/**
 * Detects generic/repetitive comments compared to existing thread messages.
 */
export function isRepetitiveComment(candidate: string, existingComments: string[]): boolean {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const normCandidate = normalize(candidate);
  if (normCandidate.length < 12) {
    return true;
  }

  const candidateTokens = new Set(normCandidate.split(' ').filter((w) => w.length > 2));
  if (candidateTokens.size < 4) {
    return true;
  }

  for (const prev of existingComments) {
    const normPrev = normalize(prev);
    if (!normPrev) continue;
    if (normPrev === normCandidate) return true;

    const prevTokens = new Set(normPrev.split(' ').filter((w) => w.length > 2));
    if (prevTokens.size === 0) continue;

    let overlap = 0;
    for (const tok of candidateTokens) {
      if (prevTokens.has(tok)) overlap += 1;
    }
    const jaccard = overlap / new Set([...candidateTokens, ...prevTokens]).size;
    if (jaccard >= 0.78) {
      return true;
    }
  }

  return false;
}
