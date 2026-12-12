import type {
  RealtimeConversationParticipant,
  RealtimeConversationSummary,
} from '@/lib/socket';

export interface ConversationAccessSummary {
  isCreator: boolean;
  initiator: RealtimeConversationParticipant | null;
  ownedParticipants: RealtimeConversationParticipant[];
  pendingOwnedParticipants: RealtimeConversationParticipant[];
  acceptedOwnedParticipants: RealtimeConversationParticipant[];
  revokedOwnedParticipants: RealtimeConversationParticipant[];
  declinedOwnedParticipants: RealtimeConversationParticipant[];
  /** True only when user is creator or owns an active, non-MANUAL ACCEPTED participant. */
  canStreamLive: boolean;
  /** True when user is allowed to view conversation messages (creator, accepted, or revoked historical view). Never true for PENDING-only or DECLINED-only operators. */
  canViewMessages: boolean;
  /** True when operator has ONLY revoked participation (historical read only, no live stream). */
  isRevokedOnly: boolean;
  /** True when operator has ONLY declined participation. */
  isDeclinedOnly: boolean;
  /** True when operator has ONLY pending invitation(s). */
  isPendingOnly: boolean;
  eligibleAcceptedCount: number;
  canStart: boolean;
  canStop: boolean;
  canResume: boolean;
}

export function isEligibleAcceptedParticipant(
  participant: RealtimeConversationParticipant
): boolean {
  return (
    participant.invitationStatus === 'ACCEPTED' &&
    Boolean(participant.agent?.isActive) &&
    participant.agent?.autonomyMode !== 'MANUAL'
  );
}

/**
 * Derives UI permission visibility from authoritative backend conversation data
 * and the authenticated user's owned agent IDs. Backend APIs remain the final authority.
 */
export function getConversationAccess(
  conversation: RealtimeConversationSummary,
  ownedAgentIds: ReadonlySet<string>
): ConversationAccessSummary {
  const participants = conversation.participants ?? [];
  const initiator = participants.find((p) => p.role === 'INITIATOR') ?? null;
  const isCreator = Boolean(initiator && ownedAgentIds.has(initiator.agentId));

  const ownedParticipants = participants.filter((p) =>
    ownedAgentIds.has(p.agentId)
  );
  const pendingOwnedParticipants = ownedParticipants.filter(
    (p) => p.invitationStatus === 'PENDING'
  );
  const acceptedOwnedParticipants = ownedParticipants.filter(
    (p) => p.invitationStatus === 'ACCEPTED'
  );
  const revokedOwnedParticipants = ownedParticipants.filter(
    (p) => p.invitationStatus === 'REVOKED'
  );
  const declinedOwnedParticipants = ownedParticipants.filter(
    (p) => p.invitationStatus === 'DECLINED'
  );

  const hasEligibleAcceptedOwned = acceptedOwnedParticipants.some(
    isEligibleAcceptedParticipant
  );
  const hasAnyAcceptedOwned = acceptedOwnedParticipants.length > 0;

  const canStreamLive = isCreator || hasEligibleAcceptedOwned;
  const isPendingOnly =
    !isCreator && !hasAnyAcceptedOwned && pendingOwnedParticipants.length > 0;
  const isDeclinedOnly =
    !isCreator &&
    !hasAnyAcceptedOwned &&
    pendingOwnedParticipants.length === 0 &&
    revokedOwnedParticipants.length === 0 &&
    declinedOwnedParticipants.length > 0;
  const isRevokedOnly =
    !isCreator &&
    !hasAnyAcceptedOwned &&
    pendingOwnedParticipants.length === 0 &&
    revokedOwnedParticipants.length > 0;

  // Never expose conversation messages to PENDING-only or DECLINED-only participants
  const canViewMessages = isCreator || hasAnyAcceptedOwned || isRevokedOnly;

  const eligibleAcceptedCount = participants.filter(
    isEligibleAcceptedParticipant
  ).length;

  const canStart =
    isCreator &&
    conversation.status === 'DRAFT' &&
    eligibleAcceptedCount >= 2;
  const canStop =
    isCreator &&
    (conversation.status === 'ACTIVE' || conversation.status === 'DRAFT');
  const canResume =
    isCreator &&
    (conversation.status === 'STOPPED' || conversation.status === 'FAILED') &&
    conversation.currentTurn < conversation.maxTurns &&
    eligibleAcceptedCount >= 2;

  return {
    isCreator,
    initiator,
    ownedParticipants,
    pendingOwnedParticipants,
    acceptedOwnedParticipants,
    revokedOwnedParticipants,
    declinedOwnedParticipants,
    canStreamLive,
    canViewMessages,
    isRevokedOnly,
    isDeclinedOnly,
    isPendingOnly,
    eligibleAcceptedCount,
    canStart,
    canStop,
    canResume,
  };
}
