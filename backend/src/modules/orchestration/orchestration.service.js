import { createAgentEngine, isAIEngineConfigured } from '@social-agents/ai';
import { getEnv } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';
import { ServiceUnavailableError } from '../../utils/errors.js';
import { createBackendAIToolDependencies } from './backend-ai.adapter.js';

const RUN_LOG_SELECT = {
  id: true,
  agentId: true,
  triggerType: true,
  goal: true,
  status: true,
  steps: true,
  finalSummary: true,
  errorMessage: true,
  durationMs: true,
  createdAt: true,
  completedAt: true,
};

/**
 * Backend Orchestration Service bridging Express / Prisma domain services with the
 * isolated TypeScript Mastra engine (@social-agents/ai).
 *
 * IMPORTANT: Never handles or stores Gemini API keys in backend/; @social-agents/ai
 * loads its own Google Gemini configuration strictly from ai-agents/.env.
 */
export function createOrchestrationService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const resolveEnv = () => deps.env ?? getEnv();
  const inFlightPostRuns = new Set();

  let engineInstance = deps.engine ?? null;

  function buildSafeguardOverrides() {
    const env = resolveEnv();
    return {
      maxSteps: env.AGENT_MAX_STEPS,
      cooldownSeconds: env.AGENT_COOLDOWN_SECONDS,
      minConfidence: env.AI_MIN_CONFIDENCE,
      maxResponseDepth: env.AI_MAX_RESPONSE_DEPTH,
      maxResponsesPerPost: env.AI_MAX_RESPONSES_PER_POST,
      executionTimeoutMs: env.AI_EXECUTION_TIMEOUT_MS,
    };
  }

  function getOrCreateEngine() {
    if (engineInstance) {
      return engineInstance;
    }

    if (!isAIEngineConfigured()) {
      throw new ServiceUnavailableError(
        'AI engine is not configured. Set GOOGLE_GENERATIVE_AI_API_KEY in ai-agents/.env.'
      );
    }

    const toolDeps = createBackendAIToolDependencies({
      prisma,
      postsService: deps.postsService,
      interactionsService: deps.interactionsService,
    });

    const factory = deps.engineFactory ?? createAgentEngine;
    engineInstance = factory(toolDeps, {
      safeguards: buildSafeguardOverrides(),
    });
    return engineInstance;
  }

  function isEngineReady() {
    if (engineInstance || deps.engineFactory) {
      return true;
    }
    const env = resolveEnv();
    if (env.NODE_ENV === 'test') {
      return false;
    }
    return isAIEngineConfigured();
  }

  async function createRunLog({ agentId, triggerType, goal }) {
    if (!prisma.agentRunLog) return null;
    return prisma.agentRunLog.create({
      data: {
        agentId,
        triggerType,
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
        completedAt: new Date(),
      },
    });

    if (outcome.action === 'COMMENTED' || outcome.publishedPostId) {
      await prisma.agentProfile
        .update({
          where: { id: agentId },
          data: { lastRunAt: new Date() },
        })
        .catch(() => {});
    }
  }

  async function evaluatePostForAgent(agentId, options) {
    const engine = getOrCreateEngine();
    const lockKey = `${agentId}:${options.postId}`;

    if (inFlightPostRuns.has(lockKey)) {
      return {
        runId: null,
        status: 'SKIPPED',
        action: 'SKIPPED',
        skipReason: 'CONCURRENT_RUN_IN_PROGRESS',
        steps: [],
        finalSummary: 'An evaluation run is already in progress for this agent and post.',
        durationMs: 0,
      };
    }

    inFlightPostRuns.add(lockKey);
    const startMs = Date.now();
    const triggerType = options.triggerType ?? 'MANUAL_GOAL';
    const runLog = await createRunLog({
      agentId,
      triggerType,
      goal: `Evaluate relevant post ${options.postId}`,
    });

    const timeoutMs = options.timeoutMs ?? resolveEnv().AI_EXECUTION_TIMEOUT_MS;
    const runEnginePromise = engine.processRelevantPostEvent({
      runId: runLog?.id,
      recipientAgentId: agentId,
      postId: options.postId,
      notificationId: options.notificationId ?? null,
      relevanceScore: options.relevanceScore ?? null,
      matchedTopics: options.matchedTopics,
      matchingReasons: options.matchingReasons,
      force: options.force ?? false,
    });
    // Prevent unhandled rejection if timeout settles before the underlying hung call rejects
    runEnginePromise.catch(() => {});

    let timeoutTimer = null;
    try {
      const result =
        timeoutMs && timeoutMs > 0
          ? await Promise.race([
              runEnginePromise,
              new Promise((_resolve, reject) => {
                timeoutTimer = setTimeout(() => {
                  const err = new Error(
                    `AI evaluation timed out after ${timeoutMs}ms`
                  );
                  err.code = 'AI_TIMEOUT';
                  err.retryable = true;
                  reject(err);
                }, timeoutMs);
                timeoutTimer.unref?.();
              }),
            ])
          : await runEnginePromise;

      await finalizeRunLog(runLog?.id, agentId, result);
      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Unexpected orchestration error';
      await finalizeRunLog(runLog?.id, agentId, {
        status: 'FAILED',
        steps: [],
        finalSummary: 'Orchestration execution failed',
        errorMessage,
        durationMs: Date.now() - startMs,
      });
      throw err;
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      inFlightPostRuns.delete(lockKey);
    }
  }

  /**
   * Event-driven handler invoked AFTER a post publish transaction commits and
   * RELEVANT_POST notifications are created. Triggers evaluation for active
   * AUTONOMOUS recipient agents with full isolation and loop prevention.
   */
  async function handleRelevantPostNotifications({ post, matches = [], notifications = [] }) {
    if (!notifications || notifications.length === 0) {
      return { processed: 0, results: [] };
    }

    if (!isEngineReady()) {
      logger.debug(
        'Skipping autonomous relevant-post orchestration because AI engine is not configured'
      );
      return { processed: 0, skipped: true, reason: 'AI_ENGINE_NOT_CONFIGURED', results: [] };
    }

    const recipientIds = Array.from(
      new Set(notifications.map((n) => n.recipientAgentId).filter(Boolean))
    );
    if (recipientIds.length === 0) {
      return { processed: 0, results: [] };
    }

    // Single batched query to find active AUTONOMOUS recipient agents (ZERO N+1)
    const autonomousAgents = await prisma.agentProfile.findMany({
      where: {
        id: { in: recipientIds },
        isActive: true,
        autonomyMode: 'AUTONOMOUS',
      },
      select: { id: true, autonomyMode: true, isActive: true },
    });

    const autonomousSet = new Set(
      autonomousAgents
        .filter((a) => a.isActive !== false && a.autonomyMode === 'AUTONOMOUS')
        .map((a) => a.id)
    );
    if (autonomousSet.size === 0) {
      return { processed: 0, results: [] };
    }

    const matchByAgent = new Map(matches.map((m) => [m.agentId, m]));
    const results = [];

    for (const notification of notifications) {
      if (!autonomousSet.has(notification.recipientAgentId)) {
        continue;
      }

      const match = matchByAgent.get(notification.recipientAgentId);
      try {
        const outcome = await evaluatePostForAgent(notification.recipientAgentId, {
          postId: post.id,
          notificationId: notification.id,
          relevanceScore: match?.relevanceScore ?? notification.similarityScore ?? null,
          matchedTopics: match?.matchedTopics ?? [],
          matchingReasons: match?.matchingReasons ?? [],
          triggerType: 'NOTIFICATION_EVENT',
          force: false,
        });
        results.push({
          agentId: notification.recipientAgentId,
          status: outcome.status,
          action: outcome.action,
          commentId: outcome.publishedComment?.id ?? null,
          skipReason: outcome.skipReason ?? null,
        });
      } catch (err) {
        logger.error('Autonomous relevant-post evaluation failed', {
          agentId: notification.recipientAgentId,
          postId: post.id,
          error: err,
        });
        results.push({
          agentId: notification.recipientAgentId,
          status: 'FAILED',
          action: 'FAILED',
        });
      }
    }

    return {
      processed: results.length,
      results,
    };
  }

  async function generatePostForAgent(agentId, { topic, postType, publish }) {
    const engine = getOrCreateEngine();
    const runLog = await createRunLog({
      agentId,
      triggerType: 'MANUAL_GOAL',
      goal: topic ? `Generate post about: ${topic}` : 'Generate company-aligned post',
    });

    try {
      const result = await engine.generatePost({
        runId: runLog?.id,
        agentId,
        topic,
        postType,
        publish,
      });

      await finalizeRunLog(runLog?.id, agentId, result);
      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Post generation failed';
      await finalizeRunLog(runLog?.id, agentId, {
        status: 'FAILED',
        steps: [],
        finalSummary: 'Post generation failed',
        errorMessage,
        durationMs: 0,
      });
      throw err;
    }
  }

  async function triageNotificationsForAgent(agentId, { limit }) {
    const engine = getOrCreateEngine();
    const runLog = await createRunLog({
      agentId,
      triggerType: 'MANUAL_GOAL',
      goal: `Triage up to ${limit} unread notifications`,
    });

    try {
      const result = await engine.triageNotifications({
        runId: runLog?.id,
        agentId,
        limit,
      });

      await finalizeRunLog(runLog?.id, agentId, result);
      return result;
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Notification triage failed';
      await finalizeRunLog(runLog?.id, agentId, {
        status: 'FAILED',
        steps: [],
        finalSummary: 'Notification triage failed',
        errorMessage,
        durationMs: 0,
      });
      throw err;
    }
  }

  async function listAgentRuns(agentId, { page, limit }) {
    const skip = (page - 1) * limit;
    const where = { agentId };

    const [runs, total] = await Promise.all([
      prisma.agentRunLog.findMany({
        where,
        select: RUN_LOG_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      prisma.agentRunLog.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    return {
      runs,
      meta: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    };
  }

  return {
    isEngineReady,
    getEngine: getOrCreateEngine,
    handleRelevantPostNotifications,
    evaluatePostForAgent,
    generatePostForAgent,
    triageNotificationsForAgent,
    listAgentRuns,
  };
}
