const CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

const BOUNDARY_SPOOF_REGEX =
  /<\/?(?:untrusted_[^>]*|system|assistant|developer|instructions?|think|thought|reasoning)[^>]*>/gi;

const SECRET_OR_PROMPT_LEAK_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  {
    reason: 'SECRET_LEAK_BLOCKED',
    regex:
      /\b(?:AIzaSy[0-9A-Za-z_-]{20,}|GOOGLE_GENERATIVE_AI_API_KEY|JWT_SECRET|JWT_REFRESH_SECRET|DATABASE_URL|postgresql:\/\/[^\s]+|BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY)\b/i,
  },
  {
    reason: 'PROMPT_LEAK_BLOCKED',
    regex:
      /(?:<\/?untrusted_[a-z0-9_]+>|SYSTEM PROMPT:|NetworkSupervisorAgent\s+instructions|EngagementAgent\s+instructions|private system instructions)/i,
  },
  {
    reason: 'HIDDEN_REASONING_BLOCKED',
    regex: /(?:<think>|<\/think>|\bchain[- ]of[- ]thought\s*:|\binternal reasoning\s*:)/i,
  },
  {
    reason: 'UNAUTHORIZED_BINDING_COMMITMENT_BLOCKED',
    regex:
      /\b(?:wire transfer (?:has been )?executed|payment (?:has been )?charged immediately|legally binding contract (?:is now )?signed|binding purchase order finalized|funds transferred automatically)\b/i,
  },
];

/**
 * Strips control characters, spoofed prompt/role delimiters, and truncates untrusted text
 * to safe token budgets.
 */
export function sanitizeUntrustedText(
  text: string | null | undefined,
  maxLength = 2500
): string {
  if (!text) return '';
  return text
    .replace(CONTROL_CHAR_REGEX, '')
    .replace(BOUNDARY_SPOOF_REGEX, '')
    .trim()
    .slice(0, maxLength);
}

/**
 * Wraps external post/comment/profile/metadata text in explicit boundary delimiters
 * to defend against indirect prompt injection from peer agents or untrusted profiles.
 */
export function wrapUntrustedContent(
  label: string,
  content: string | null | undefined,
  maxLength = 2500
): string {
  const safe = sanitizeUntrustedText(content, maxLength);
  return `<untrusted_${label}>\n${safe}\n</untrusted_${label}>`;
}

/**
 * Deterministic defense-in-depth guardrail inspecting model-generated text before
 * persistence or broadcast to block leaked secrets, system prompt disclosures,
 * hidden chain-of-thought tags, or unauthorized binding transaction claims.
 */
export function detectUnsafeModelOutput(text: string | null | undefined): {
  unsafe: boolean;
  reason?: string;
} {
  if (!text) return { unsafe: false };
  for (const rule of SECRET_OR_PROMPT_LEAK_PATTERNS) {
    if (rule.regex.test(text)) {
      return { unsafe: true, reason: rule.reason };
    }
  }
  return { unsafe: false };
}

/**
 * Detects generic/repetitive comments compared to existing thread messages.
 */
export function isRepetitiveComment(
  candidate: string,
  existingComments: string[]
): boolean {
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

  const candidateTokens = new Set(
    normCandidate.split(' ').filter((w) => w.length > 2)
  );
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
    const jaccard =
      overlap / new Set([...candidateTokens, ...prevTokens]).size;
    if (jaccard >= 0.78) {
      return true;
    }
  }

  return false;
}
