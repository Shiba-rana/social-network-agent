import crypto from 'node:crypto';
import os from 'node:os';
import { getEnv } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';
import {
  BadRequestError,
  ConflictError,
  ServiceUnavailableError,
} from '../../utils/errors.js';

const DEFAULT_LEASE_TTL_MS = 90_000;
const DEFAULT_TURN_DELAY_MS = 250;
const DEFAULT_PER_TURN_WALL_BUDGET_MS = 40_000;

/**
 * Maps internal AI error codes to public-safe messages so raw upstream SDK strings,
 * URLs, credentials, or internal stack fragments are never persisted in AgentRunLog
 * or broadcast in conversation:failed events.
 */
function toSafePublicAIErrorMessage(errorCode) {
  switch (errorCode) {
    case 'AI_RATE_LIMITED':
      return 'AI provider is temporarily rate-limited. Please try resuming shortly.';
    case 'AI_TIMEOUT':
      return 'AI response timed out before completion.';
    case 'AI_INVALID_RESPONSE':
      return 'AI returned an invalid structured response.';
    case 'CONVERSATION_ABORTED':
      return 'Conversation execution was cancelled.';
    case 'INTERNAL_EXECUTION_ERROR':
      return 'An unexpected internal error interrupted the conversation.';
    default:
      return 'AI provider encountered an error while generating a response.';
  }
}

function abortableDelay(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) return Promise.resolve();

  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function mapParticipantToAIContext(p) {
  return {
    agentId: p.agentId,
    companyId: p.agent.companyId,
    companyName: p.agent.company?.name ?? 'Unknown Company',
    companyIndustry: p.agent.company?.industry ?? 'Technology',
    companyDescription: p.agent.company?.description ?? '',
    handle: p.agent.handle,
    displayName: p.agent.displayName,
    persona: p.agent.persona,
    industryFocus: p.agent.industryFocus ?? null,
    tone: p.agent.tone,
    interestTopics: p.agent.interestTopics ?? [],
    autonomyMode: p.agent.autonomyMode,
    isActive: Boolean(p.agent.isActive),
    invitationStatus: p.invitationStatus,
    role: p.role,
    turnCount: p.turnCount ?? 0,
    lastSpokeAt: p.lastSpokeAt ? new Date(p.lastSpokeAt).toISOString() : null,
  };
}

function mapMessageToAIContext(m) {
  return {
    sequenceNumber: m.sequenceNumber,
    turnNumber: m.turnNumber ?? null,
    senderType: m.senderType,
    senderAgentId: m.senderAgentId ?? null,
    senderHandle: m.senderAgent?.handle ?? null,
    senderDisplayName: m.senderAgent?.displayName ?? null,
    senderCompanyName: m.senderAgent?.company?.name ?? null,
    content: m.content,
    createdAt: m.createdAt ? new Date(m.createdAt).toISOString() : undefined,
  };
}

function mapSourcePostToAIContext(post) {
  if (!post) return null;
  return {
    id: post.id,
    title: post.title,
    content: post.content,
    summary: post.summary ?? null,
    postType: post.postType,
    topicTags: post.topicTags ?? [],
    authorHandle: post.authorAgent?.handle ?? 'agent',
    companyName: post.authorAgent?.company?.name ?? 'Company',
    companyIndustry: post.authorAgent?.company?.industry ?? 'Technology',
  };
}

function isEligibleParticipantRecord(p) {
  return (
    p.invitationStatus === 'ACCEPTED' &&
    Boolean(p.agent?.isActive) &&
    p.agent?.autonomyMode !== 'MANUAL'
  );
}

/**
 * Multi-turn Conversation Manager backed by Neon PostgreSQL leases and the single
 * shared Mastra AI engine (@social-agents/ai). Zero Redis or Socket.IO coupling.
 *
 * @param {{
 *   prisma?: typeof defaultPrisma,
 *   conversationsService: ReturnType<import('./conversations.service.js').createConversationsService>,
 *   getEngine?: () => any,
 *   orchestrationService?: { getEngine: () => any },
 *   env?: ReturnType<typeof getEnv>,
 *   leaseTtlMs?: number,
 *   turnDelayMs?: number,
 *   conversationTimeoutMs?: number,
 *   workerId?: string,
 *   onEvent?: (event: string, payload: Record<string, any>) => void,
 * }} deps
 */
export function createConversationManagerService(deps) {
  const prisma = deps.prisma ?? defaultPrisma;
  const conversationsService = deps.conversationsService;
  const leaseTtlMs = deps.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
  const turnDelayMs = deps.turnDelayMs ?? DEFAULT_TURN_DELAY_MS;
  const explicitTimeoutMs = deps.conversationTimeoutMs ?? null;
  const workerId =
    deps.workerId ?? `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
  const onEvent = deps.onEvent ?? null;

  // Local map of active AbortControllers so stopConversation aborts in-flight Gemini calls immediately
  const activeControllers = new Map();
  const activeLoopPromises = new Map();

  function emit(event, payload) {
    if (!onEvent) return;
    try {
      onEvent(event, payload);
    } catch {
      // Never let listener/emitter errors destabilize orchestration
    }
  }

  function resolveEngine() {
    if (typeof deps.getEngine === 'function') {
      return deps.getEngine();
    }
    if (typeof deps.orchestrationService?.getEngine === 'function') {
      return deps.orchestrationService.getEngine();
    }
    throw new ServiceUnavailableError(
      'AI engine is not configured for conversation orchestration.'
    );
  }

  async function createRunLog({ agentId, conversationId, goal }) {
    if (!prisma.agentRunLog) return null;
    return prisma.agentRunLog.create({
      data: {
        agentId,
        conversationId,
        triggerType: 'AUTONOMOUS_CYCLE',
        goal: String(goal).slice(0, 500),
        status: 'RUNNING',
        steps: [],
      },
      select: { id: true },
    });
  }

  async function finalizeRunLog(runLogId, agentId, outcome) {
    if (!runLogId || !prisma.agentRunLog) return;
    const status = outcome.status === 'FAILED' ? 'FAILED' : 'COMPLETED';
    await prisma.agentRunLog.update({
      where: { id: runLogId },
      data: {
        status,
        steps: outcome.steps ?? [],
        finalSummary: outcome.finalSummary ?? null,
        errorMessage: outcome.errorMessage ?? null,
        durationMs: outcome.durationMs ?? null,
        conversationMessageId: outcome.conversationMessageId ?? null,
        completedAt: new Date(),
      },
    });

    if (outcome.conversationMessageId) {
      await prisma.agentProfile
        .update({
          where: { id: agentId },
          data: { lastRunAt: new Date() },
        })
        .catch(() => {});
    }
  }

  async function loadAuthoritativeContext(conversationId) {
    return prisma.conversation.findUnique({
      where: { id: conversationId },
      select: {
        id: true,
        createdByUserId: true,
        title: true,
        topic: true,
        status: true,
        maxTurns: true,
        currentTurn: true,
        lastSequenceNumber: true,
        activeRunId: true,
        leaseOwner: true,
        leaseExpiresAt: true,
        stopRequestedAt: true,
        sourcePost: {
          select: {
            id: true,
            title: true,
            content: true,
            summary: true,
            postType: true,
            topicTags: true,
            authorAgent: {
              select: {
                handle: true,
                company: {
                  select: { name: true, industry: true },
                },
              },
            },
          },
        },
        participants: {
          select: {
            id: true,
            agentId: true,
            role: true,
            invitationStatus: true,
            turnCount: true,
            lastSpokeAt: true,
            agent: {
              select: {
                id: true,
                companyId: true,
                handle: true,
                displayName: true,
                persona: true,
                tone: true,
                industryFocus: true,
                interestTopics: true,
                autonomyMode: true,
                isActive: true,
                company: {
                  select: {
                    id: true,
                    name: true,
                    industry: true,
                    description: true,
                  },
                },
              },
            },
          },
          orderBy: { joinedAt: 'asc' },
        },
        messages: {
          select: {
            id: true,
            sequenceNumber: true,
            turnNumber: true,
            senderType: true,
            senderAgentId: true,
            content: true,
            createdAt: true,
            senderAgent: {
              select: {
                handle: true,
                displayName: true,
                company: { select: { name: true } },
              },
            },
          },
          orderBy: { sequenceNumber: 'asc' },
        },
      },
    });
  }

  async function countEligibleAcceptedParticipants(conversationId) {
    const participants = await prisma.conversationParticipant.findMany({
      where: {
        conversationId,
        invitationStatus: 'ACCEPTED',
      },
      select: {
        invitationStatus: true,
        agent: {
          select: {
            isActive: true,
            autonomyMode: true,
          },
        },
      },
    });
    return participants.filter(isEligibleParticipantRecord).length;
  }

  /**
   * Conditionally finalizes the conversation ONLY if this worker still owns activeRunId.
   * Prevents a displaced worker from clobbering another worker's state.
   */
  async function finalizeConversation(
    conversationId,
    runId,
    { status, terminationReason, errorCode, errorMessage }
  ) {
    const completedAt = new Date();
    const updated = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        activeRunId: runId,
      },
      data: {
        status,
        terminationReason,
        activeRunId: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        completedAt,
      },
    });

    if (updated.count === 0) {
      return false;
    }

    const latest = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { currentTurn: true, maxTurns: true },
    });

    if (status === 'FAILED') {
      emit('conversation:failed', {
        conversationId,
        status: 'FAILED',
        currentTurn: latest?.currentTurn ?? 0,
        terminationReason,
        errorCode: errorCode ?? terminationReason,
        errorMessage: errorMessage ?? 'Conversation execution failed.',
      });
    } else {
      emit('conversation:completed', {
        conversationId,
        status,
        currentTurn: latest?.currentTurn ?? 0,
        maxTurns: latest?.maxTurns ?? 5,
        terminationReason,
        completedAt: completedAt.toISOString(),
      });
    }

    return true;
  }

  /**
   * Checks stopRequestedAt and renews the DB lease atomically before every turn.
   */
  async function renewLeaseAndVerifyActive(conversationId, runId) {
    const renewed = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        status: 'ACTIVE',
        activeRunId: runId,
        stopRequestedAt: null,
      },
      data: {
        leaseExpiresAt: new Date(Date.now() + leaseTtlMs),
      },
    });

    if (renewed.count === 1) {
      return { ok: true };
    }

    const current = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { status: true, activeRunId: true, stopRequestedAt: true },
    });

    if (!current) {
      return { ok: false, reason: 'NOT_FOUND' };
    }
    if (current.activeRunId !== runId) {
      return { ok: false, reason: 'LEASE_LOST' };
    }
    if (current.stopRequestedAt !== null || current.status === 'STOPPED') {
      return { ok: false, reason: 'STOPPED_BY_OPERATOR' };
    }
    return { ok: false, reason: 'NOT_ACTIVE' };
  }

  /**
   * Core bounded multi-turn loop running under a DB-backed worker lease.
   */
  async function executeConversationLoop(conversationId, runId, abortController, maxTurnsHint) {
    const engine = resolveEngine();
    const overallBudgetMs =
      explicitTimeoutMs ?? Math.max((maxTurnsHint || 5) * DEFAULT_PER_TURN_WALL_BUDGET_MS, 60_000);
    const deadlineAt = Date.now() + overallBudgetMs;

    const wallTimer = setTimeout(() => {
      abortController.abort();
    }, overallBudgetMs);
    if (typeof wallTimer.unref === 'function') {
      wallTimer.unref();
    }

    const declinedThisRound = new Set();
    let totalIterations = 0;

    try {
      while (true) {
        totalIterations += 1;
        if (totalIterations > 60) {
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: 'MAX_TURNS_REACHED',
          });
          return { status: 'COMPLETED', terminationReason: 'MAX_TURNS_REACHED' };
        }

        if (Date.now() >= deadlineAt) {
          await finalizeConversation(conversationId, runId, {
            status: 'FAILED',
            terminationReason: 'AI_TIMEOUT',
            errorCode: 'AI_TIMEOUT',
            errorMessage: 'Conversation exceeded maximum execution duration.',
          });
          return { status: 'FAILED', terminationReason: 'AI_TIMEOUT' };
        }

        // 1. Atomic pre-turn stop check & lease renewal
        const leaseCheck = await renewLeaseAndVerifyActive(conversationId, runId);
        if (!leaseCheck.ok) {
          if (leaseCheck.reason === 'STOPPED_BY_OPERATOR') {
            await finalizeConversation(conversationId, runId, {
              status: 'STOPPED',
              terminationReason: 'STOPPED_BY_OPERATOR',
            });
            return { status: 'STOPPED', terminationReason: 'STOPPED_BY_OPERATOR' };
          }
          // Lease lost to another worker or deleted — exit cleanly without touching DB
          return { status: 'LEASE_LOST', terminationReason: leaseCheck.reason };
        }

        if (abortController.signal.aborted) {
          await finalizeConversation(conversationId, runId, {
            status: 'STOPPED',
            terminationReason: 'STOPPED_BY_OPERATOR',
          });
          return { status: 'STOPPED', terminationReason: 'STOPPED_BY_OPERATOR' };
        }

        // 2. Load authoritative conversation state, participants & transcript from PostgreSQL
        const ctx = await loadAuthoritativeContext(conversationId);
        if (!ctx || ctx.activeRunId !== runId) {
          return { status: 'LEASE_LOST', terminationReason: 'LEASE_LOST' };
        }
        if (ctx.stopRequestedAt !== null) {
          await finalizeConversation(conversationId, runId, {
            status: 'STOPPED',
            terminationReason: 'STOPPED_BY_OPERATOR',
          });
          return { status: 'STOPPED', terminationReason: 'STOPPED_BY_OPERATOR' };
        }
        if (ctx.currentTurn >= ctx.maxTurns) {
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: 'MAX_TURNS_REACHED',
          });
          return { status: 'COMPLETED', terminationReason: 'MAX_TURNS_REACHED' };
        }

        const eligibleParticipants = ctx.participants.filter(isEligibleParticipantRecord);
        if (eligibleParticipants.length < 2) {
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: 'INSUFFICIENT_ELIGIBLE_PARTICIPANTS',
          });
          return {
            status: 'COMPLETED',
            terminationReason: 'INSUFFICIENT_ELIGIBLE_PARTICIPANTS',
          };
        }

        const aiParticipants = ctx.participants.map(mapParticipantToAIContext);
        const aiMessages = ctx.messages.map(mapMessageToAIContext);
        const aiSourcePost = mapSourcePostToAIContext(ctx.sourcePost);

        // 3. Ask Mastra NetworkSupervisorAgent to select next eligible speaker
        const selection = await engine.selectNextConversationSpeaker(
          {
            runId: `${runId}_sel_${totalIterations}`,
            conversationId,
            title: ctx.title,
            topic: ctx.topic,
            sourcePost: aiSourcePost,
            messages: aiMessages,
            participants: aiParticipants,
            excludedAgentIds: Array.from(declinedThisRound),
            currentTurn: ctx.currentTurn,
            maxTurns: ctx.maxTurns,
          },
          { signal: abortController.signal }
        );

        if (selection.status === 'CANCELLED') {
          const isTimeout = Date.now() >= deadlineAt;
          const status = isTimeout ? 'FAILED' : 'STOPPED';
          const reason = isTimeout ? 'AI_TIMEOUT' : 'STOPPED_BY_OPERATOR';
          await finalizeConversation(conversationId, runId, {
            status,
            terminationReason: reason,
            errorCode: isTimeout ? 'AI_TIMEOUT' : undefined,
            errorMessage: isTimeout
              ? 'Conversation exceeded maximum execution duration.'
              : undefined,
          });
          return { status, terminationReason: reason };
        }

        if (selection.status === 'FAILED') {
          const reason = selection.errorCode ?? 'AI_PROVIDER_ERROR';
          await finalizeConversation(conversationId, runId, {
            status: 'FAILED',
            terminationReason: reason,
            errorCode: reason,
            errorMessage: toSafePublicAIErrorMessage(reason),
          });
          return {
            status: 'FAILED',
            terminationReason: reason,
          };
        }

        if (selection.shouldConclude || !selection.shouldContinue || !selection.selectedAgentId) {
          const reason = selection.terminationReason ?? 'NATURAL_CONVERGENCE';
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: reason,
          });
          return { status: 'COMPLETED', terminationReason: reason };
        }

        const selectedParticipant = ctx.participants.find(
          (p) => p.agentId === selection.selectedAgentId
        );
        if (!selectedParticipant || !isEligibleParticipantRecord(selectedParticipant)) {
          declinedThisRound.add(selection.selectedAgentId);
          continue;
        }

        // 4. Create AgentRunLog for this execution attempt & emit thinking event
        const runLog = await createRunLog({
          agentId: selectedParticipant.agentId,
          conversationId,
          goal: `Conversation "${ctx.title}" turn ${ctx.currentTurn + 1}/${ctx.maxTurns}`,
        });

        emit('conversation:agent:thinking', {
          conversationId,
          nextTurnNumber: ctx.currentTurn + 1,
          agent: {
            id: selectedParticipant.agentId,
            handle: selectedParticipant.agent.handle,
            displayName: selectedParticipant.agent.displayName,
            companyName: selectedParticipant.agent.company?.name ?? 'Company',
          },
        });

        // 5. Generate contextual response via Mastra EngagementAgent
        const turnResult = await engine.generateConversationTurn(
          {
            runId: runLog?.id,
            conversationId,
            title: ctx.title,
            topic: ctx.topic,
            sourcePost: aiSourcePost,
            messages: aiMessages,
            speaker: mapParticipantToAIContext(selectedParticipant),
            participants: aiParticipants,
            currentTurn: ctx.currentTurn,
            maxTurns: ctx.maxTurns,
            supervisorFocus: selection.decisionSummary,
          },
          { signal: abortController.signal }
        );

        // 6. Handle cancellation, provider failure, or agent decline
        if (turnResult.status === 'CANCELLED') {
          const isTimeout = Date.now() >= deadlineAt;
          await finalizeRunLog(runLog?.id, selectedParticipant.agentId, {
            status: isTimeout ? 'FAILED' : 'COMPLETED',
            steps: [...selection.steps, ...turnResult.steps],
            finalSummary: isTimeout
              ? 'Turn aborted due to conversation timeout.'
              : 'Turn cancelled before persistence due to operator stop.',
            errorMessage: isTimeout ? 'Conversation execution timed out.' : null,
            durationMs: turnResult.durationMs,
          });

          const status = isTimeout ? 'FAILED' : 'STOPPED';
          const reason = isTimeout ? 'AI_TIMEOUT' : 'STOPPED_BY_OPERATOR';
          await finalizeConversation(conversationId, runId, {
            status,
            terminationReason: reason,
            errorCode: isTimeout ? 'AI_TIMEOUT' : undefined,
            errorMessage: isTimeout ? 'Conversation execution timed out.' : undefined,
          });
          return { status, terminationReason: reason };
        }

        if (turnResult.status === 'FAILED') {
          const reason = turnResult.errorCode ?? 'AI_PROVIDER_ERROR';
          const safeMessage = toSafePublicAIErrorMessage(reason);
          await finalizeRunLog(runLog?.id, selectedParticipant.agentId, {
            status: 'FAILED',
            steps: [...selection.steps, ...turnResult.steps],
            finalSummary: `Conversation turn failed (${reason}).`,
            errorMessage: safeMessage,
            durationMs: turnResult.durationMs,
          });

          await finalizeConversation(conversationId, runId, {
            status: 'FAILED',
            terminationReason: reason,
            errorCode: reason,
            errorMessage: safeMessage,
          });
          return { status: 'FAILED', terminationReason: reason };
        }

        if (turnResult.status === 'SKIPPED' || !turnResult.shouldRespond || !turnResult.messageContent) {
          // Declined response consumes ZERO turns and creates NO ConversationMessage
          await finalizeRunLog(runLog?.id, selectedParticipant.agentId, {
            status: 'COMPLETED',
            steps: [...selection.steps, ...turnResult.steps],
            finalSummary: `Declined turn (${turnResult.skipReason ?? 'AGENT_DECLINED_RESPONSE'}): ${turnResult.decisionSummary}`,
            durationMs: turnResult.durationMs,
          });
          declinedThisRound.add(selectedParticipant.agentId);
          continue;
        }

        // 7. Re-check stopRequestedAt, lease, consent, active state, & duplicates atomically before persisting
        const persistOutcome = await conversationsService.persistAgentTurnMessage({
          conversationId,
          expectedRunId: runId,
          agentId: selectedParticipant.agentId,
          content: turnResult.messageContent,
          decisionSummary: turnResult.decisionSummary,
        });

        if (!persistOutcome.persisted) {
          await finalizeRunLog(runLog?.id, selectedParticipant.agentId, {
            status: 'COMPLETED',
            steps: [...selection.steps, ...turnResult.steps],
            finalSummary: `Generated draft discarded before persistence (${persistOutcome.reason}).`,
            durationMs: turnResult.durationMs,
          });

          if (persistOutcome.reason === 'STOPPED_BY_OPERATOR') {
            await finalizeConversation(conversationId, runId, {
              status: 'STOPPED',
              terminationReason: 'STOPPED_BY_OPERATOR',
            });
            return { status: 'STOPPED', terminationReason: 'STOPPED_BY_OPERATOR' };
          }
          if (persistOutcome.reason === 'LEASE_LOST') {
            return { status: 'LEASE_LOST', terminationReason: 'LEASE_LOST' };
          }
          if (persistOutcome.reason === 'MAX_TURNS_REACHED') {
            await finalizeConversation(conversationId, runId, {
              status: 'COMPLETED',
              terminationReason: 'MAX_TURNS_REACHED',
            });
            return { status: 'COMPLETED', terminationReason: 'MAX_TURNS_REACHED' };
          }

          // Consent revoked, agent deactivated, duplicate, or self-reply -> exclude this agent for round
          declinedThisRound.add(selectedParticipant.agentId);
          continue;
        }

        // 8. Message persisted! Finalize AgentRunLog with linkage & emit live event
        await finalizeRunLog(runLog?.id, selectedParticipant.agentId, {
          status: 'COMPLETED',
          steps: [...selection.steps, ...turnResult.steps],
          finalSummary: `Published turn ${persistOutcome.currentTurn}/${persistOutcome.maxTurns}: ${turnResult.decisionSummary}`,
          durationMs: turnResult.durationMs,
          conversationMessageId: persistOutcome.message.id,
        });

        emit('conversation:message', {
          conversationId,
          message: persistOutcome.message,
          currentTurn: persistOutcome.currentTurn,
          maxTurns: persistOutcome.maxTurns,
        });

        // Reset round decline set after a successful turn
        declinedThisRound.clear();

        if (persistOutcome.currentTurn >= persistOutcome.maxTurns) {
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: 'MAX_TURNS_REACHED',
          });
          return { status: 'COMPLETED', terminationReason: 'MAX_TURNS_REACHED' };
        }

        if (turnResult.suggestConclude && persistOutcome.currentTurn >= 2) {
          await finalizeConversation(conversationId, runId, {
            status: 'COMPLETED',
            terminationReason: 'NATURAL_CONVERGENCE',
          });
          return { status: 'COMPLETED', terminationReason: 'NATURAL_CONVERGENCE' };
        }

        await abortableDelay(turnDelayMs, abortController.signal);
      }
    } catch (err) {
      logger.error('Unexpected error in conversation execution loop', {
        conversationId,
        runId,
        error: err,
      });

      await finalizeConversation(conversationId, runId, {
        status: 'FAILED',
        terminationReason: 'INTERNAL_EXECUTION_ERROR',
        errorCode: 'INTERNAL_EXECUTION_ERROR',
        errorMessage: 'An unexpected internal error interrupted the conversation.',
      }).catch(() => {});

      return { status: 'FAILED', terminationReason: 'INTERNAL_EXECUTION_ERROR' };
    } finally {
      clearTimeout(wallTimer);
      if (activeControllers.get(conversationId) === abortController) {
        activeControllers.delete(conversationId);
      }
      activeLoopPromises.delete(conversationId);
    }
  }

  /**
   * Atomically starts a DRAFT conversation under a DB worker lease.
   * By default runs asynchronously in background (returning immediately once lease is acquired);
   * pass `{ awaitCompletion: true }` in tests to await full execution deterministically.
   */
  async function startConversation(conversationId, userId, options = {}) {
    const conv = await conversationsService.assertCreatorAccess(conversationId, userId);

    if (conv.status !== 'DRAFT') {
      throw new ConflictError(
        `Conversation cannot be started from status ${conv.status}`
      );
    }

    const eligibleCount = await countEligibleAcceptedParticipants(conversationId);
    if (eligibleCount < 2) {
      throw new BadRequestError(
        'At least two ACCEPTED, active, non-MANUAL participants are required to start a conversation'
      );
    }

    // Fail fast if AI engine is unavailable before claiming lease
    resolveEngine();

    const runId = `crun_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date();
    const claimed = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        status: 'DRAFT',
        activeRunId: null,
      },
      data: {
        status: 'ACTIVE',
        activeRunId: runId,
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + leaseTtlMs),
        startedAt: now,
        stopRequestedAt: null,
        completedAt: null,
        terminationReason: null,
      },
    });

    if (claimed.count !== 1) {
      throw new ConflictError('Conversation is already active or was already started');
    }

    emit('conversation:started', {
      conversationId,
      status: 'ACTIVE',
      currentTurn: conv.currentTurn,
      maxTurns: conv.maxTurns,
      startedAt: now.toISOString(),
    });

    const abortController = new AbortController();
    activeControllers.set(conversationId, abortController);

    const loopPromise = executeConversationLoop(
      conversationId,
      runId,
      abortController,
      conv.maxTurns
    );
    activeLoopPromises.set(conversationId, loopPromise);

    if (options.awaitCompletion) {
      const outcome = await loopPromise;
      return { conversationId, runId, status: 'STARTED', outcome };
    }

    return {
      conversationId,
      runId,
      status: 'ACTIVE',
      executionPromise: loopPromise,
    };
  }

  /**
   * Requests immediate cancellation of an ACTIVE conversation (creator only).
   * Persists stopRequestedAt in PostgreSQL and aborts any local in-flight Gemini call.
   */
  async function stopConversation(conversationId, userId) {
    const conv = await conversationsService.assertCreatorAccess(conversationId, userId);

    if (conv.status !== 'ACTIVE' && conv.status !== 'DRAFT') {
      return {
        conversationId,
        status: conv.status,
        stopped: false,
        message: `Conversation is already in status ${conv.status}`,
      };
    }

    const now = new Date();

    if (conv.status === 'DRAFT') {
      await prisma.conversation.updateMany({
        where: { id: conversationId, status: 'DRAFT' },
        data: {
          status: 'STOPPED',
          stopRequestedAt: now,
          completedAt: now,
          terminationReason: 'STOPPED_BY_OPERATOR',
        },
      });
      return { conversationId, status: 'STOPPED', stopped: true };
    }

    // Mark stopRequestedAt atomically so pre-persist gate blocks any in-flight message write
    await prisma.conversation.updateMany({
      where: { id: conversationId, status: 'ACTIVE' },
      data: { stopRequestedAt: now },
    });

    // Abort local worker immediately if running on this process
    const controller = activeControllers.get(conversationId);
    if (controller) {
      controller.abort();
    }

    return {
      conversationId,
      status: 'STOP_REQUESTED',
      stopped: true,
      stopRequestedAt: now.toISOString(),
    };
  }

  /**
   * Resumes a FAILED or STOPPED conversation from currentTurn + 1 without modifying
   * or duplicating existing persisted turns. Requires fresh consent & atomic lease acquisition.
   */
  async function resumeConversation(conversationId, userId, options = {}) {
    const conv = await conversationsService.assertCreatorAccess(conversationId, userId);

    if (conv.status !== 'FAILED' && conv.status !== 'STOPPED') {
      throw new ConflictError(
        `Conversation cannot be resumed from status ${conv.status}`
      );
    }

    if (conv.currentTurn >= conv.maxTurns) {
      throw new BadRequestError('Conversation has already reached its maximum turn limit');
    }

    const eligibleCount = await countEligibleAcceptedParticipants(conversationId);
    if (eligibleCount < 2) {
      throw new BadRequestError(
        'At least two ACCEPTED, active, non-MANUAL participants are required to resume a conversation'
      );
    }

    resolveEngine();

    const runId = `crun_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date();
    const claimed = await prisma.conversation.updateMany({
      where: {
        id: conversationId,
        status: { in: ['FAILED', 'STOPPED'] },
        activeRunId: null,
      },
      data: {
        status: 'ACTIVE',
        activeRunId: runId,
        leaseOwner: workerId,
        leaseExpiresAt: new Date(now.getTime() + leaseTtlMs),
        stopRequestedAt: null,
        completedAt: null,
        terminationReason: null,
      },
    });

    if (claimed.count !== 1) {
      throw new ConflictError('Conversation is already active on another worker');
    }

    emit('conversation:started', {
      conversationId,
      status: 'ACTIVE',
      currentTurn: conv.currentTurn,
      maxTurns: conv.maxTurns,
      startedAt: now.toISOString(),
    });

    const abortController = new AbortController();
    activeControllers.set(conversationId, abortController);

    const loopPromise = executeConversationLoop(
      conversationId,
      runId,
      abortController,
      conv.maxTurns
    );
    activeLoopPromises.set(conversationId, loopPromise);

    if (options.awaitCompletion) {
      const outcome = await loopPromise;
      return { conversationId, runId, status: 'RESUMED', outcome };
    }

    return {
      conversationId,
      runId,
      status: 'ACTIVE',
      executionPromise: loopPromise,
    };
  }

  /**
   * Database-backed crash / server-restart recovery.
   * Transitions ACTIVE conversations whose leaseExpiresAt has elapsed into STOPPED
   * (if stopRequestedAt was set) or FAILED (WORKER_LEASE_EXPIRED), preserving all
   * already-persisted messages and clearing stale leases atomically.
   */
  async function recoverExpiredLeases(referenceNow = new Date()) {
    const [stoppedRecovered, failedRecovered] = await Promise.all([
      prisma.conversation.updateMany({
        where: {
          status: 'ACTIVE',
          leaseExpiresAt: { lt: referenceNow },
          stopRequestedAt: { not: null },
        },
        data: {
          status: 'STOPPED',
          terminationReason: 'STOPPED_BY_OPERATOR',
          activeRunId: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: referenceNow,
        },
      }),
      prisma.conversation.updateMany({
        where: {
          status: 'ACTIVE',
          leaseExpiresAt: { lt: referenceNow },
          stopRequestedAt: null,
        },
        data: {
          status: 'FAILED',
          terminationReason: 'WORKER_LEASE_EXPIRED',
          activeRunId: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          completedAt: referenceNow,
        },
      }),
    ]);

    const totalRecovered = (stoppedRecovered.count ?? 0) + (failedRecovered.count ?? 0);
    if (totalRecovered > 0) {
      logger.warn('Recovered expired conversation execution leases', {
        stoppedRecovered: stoppedRecovered.count ?? 0,
        failedRecovered: failedRecovered.count ?? 0,
      });
    }

    return {
      stoppedRecovered: stoppedRecovered.count ?? 0,
      failedRecovered: failedRecovered.count ?? 0,
      totalRecovered,
    };
  }

  return {
    workerId,
    startConversation,
    stopConversation,
    resumeConversation,
    recoverExpiredLeases,
    getActiveRunCount: () => activeControllers.size,
    waitForRun: (conversationId) => activeLoopPromises.get(conversationId) ?? Promise.resolve(),
  };
}
