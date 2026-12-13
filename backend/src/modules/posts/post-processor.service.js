import crypto from 'node:crypto';
import { logger as defaultLogger } from '../../config/logger.js';
import { prisma as defaultPrisma } from '../../config/prisma.js';

const DEFAULT_MAX_CONCURRENCY = 2;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_RETRY_DELAY_MS = 500;
const DEFAULT_EMBEDDING_TIMEOUT_MS = 8_000;
const DEFAULT_AGENT_TIMEOUT_MS = 25_000;
const DEFAULT_MAX_TRACKED_JOBS = 500;

const PERMANENT_ERROR_CODES = new Set([
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'AI_SCHEMA_INVALID',
  'AI_ENGINE_NOT_CONFIGURED',
  'AI_UNSAFE_OUTPUT',
]);

function sanitizeErrorMessage(err) {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown processing error');
  return raw
    .replace(/postgresql:\/\/[^\s]+/gi, 'postgresql://***')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .slice(0, 300);
}

/**
 * Determines whether an error during background post processing is transient and
 * eligible for controlled retry.
 */
export function isTransientProcessingError(err) {
  if (!err) return false;
  if (err.retryable === false) return false;
  if (err.code && PERMANENT_ERROR_CODES.has(err.code)) return false;

  const status = err.statusCode ?? err.status;
  if (typeof status === 'number' && status >= 400 && status < 500 && status !== 408 && status !== 429) {
    return false;
  }

  if (
    err.retryable === true ||
    err.code === 'AI_TIMEOUT' ||
    err.code === 'AI_RATE_LIMITED' ||
    err.code === 'ETIMEDOUT' ||
    err.code === 'ECONNRESET' ||
    err.code === 'ECONNREFUSED' ||
    err.code === 'P1001' ||
    err.code === 'P2024' ||
    err.code === 'P2028' ||
    status === 408 ||
    status === 429 ||
    (typeof status === 'number' && status >= 500)
  ) {
    return true;
  }

  const msg = String(err.message ?? '').toLowerCase();
  return (
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('rate limit') ||
    msg.includes('429') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('connection') ||
    msg.includes('transaction') ||
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('500') ||
    msg.includes('gemini') ||
    msg.includes('upstream')
  );
}

function sleepWithAbort(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Background worker shutting down'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Background worker shutting down'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function withTimeout(promiseFactory, timeoutMs, label) {
  if (!timeoutMs || timeoutMs <= 0) {
    return promiseFactory();
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`${label} timed out after ${timeoutMs}ms`);
      err.code = 'AI_TIMEOUT';
      err.retryable = true;
      reject(err);
    }, timeoutMs);
    timer.unref?.();

    Promise.resolve()
      .then(() => promiseFactory())
      .then(
        (value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
  });
}

/**
 * Creates the Stage 2 asynchronous post-processing worker.
 *
 * Architecture:
 * - Post persistence commits inside a short single-row DB write and immediately returns HTTP 201.
 * - Background execution runs completely outside HTTP request handling and outside interactive DB transactions:
 *   1. Post embedding generation & parameterized pgvector persistence (non-fatal, bounded timeout)
 *   2. Relevance matching & idempotent deduplicated notification delivery (with controlled retry)
 *   3. Per-agent autonomous Gemini engagement (with duplicate-comment prevention, timeout, & controlled retry)
 *   4. Structured metrics, AgentRunLog failure persistence, and graceful shutdown draining
 *
 * Single-instance limitation:
 * - Job queue state is in-process; if the Render Node.js instance crashes hard (SIGKILL) mid-flight,
 *   the post remains safely persisted in PostgreSQL while uncompleted AI engagement would require
 *   re-triggering or upgrading to a PostgreSQL outbox table for multi-instance deployments.
 */
export function createPostProcessorService(deps = {}) {
  const prisma = deps.prisma ?? defaultPrisma;
  const logger = deps.logger ?? defaultLogger;
  const embeddingSyncService = deps.embeddingSyncService ?? null;
  const relevanceMatchingService = deps.relevanceMatchingService ?? null;
  const notificationsService = deps.notificationsService ?? null;
  const getOrchestrationService =
    typeof deps.getOrchestrationService === 'function'
      ? deps.getOrchestrationService
      : () => deps.orchestrationService ?? null;
  const onRelevantPostNotifications = deps.onRelevantPostNotifications ?? null;

  const env = deps.env ?? {};
  const maxConcurrency = Math.max(
    1,
    deps.maxConcurrency ?? env.POST_PROCESSOR_MAX_CONCURRENCY ?? DEFAULT_MAX_CONCURRENCY
  );
  const maxRetries = Math.max(
    0,
    deps.maxRetries ?? env.POST_PROCESSOR_MAX_RETRIES ?? DEFAULT_MAX_RETRIES
  );
  const retryDelayMs = Math.max(
    0,
    deps.retryDelayMs ?? env.POST_PROCESSOR_RETRY_DELAY_MS ?? DEFAULT_RETRY_DELAY_MS
  );
  const embeddingTimeoutMs = Math.max(
    100,
    deps.embeddingTimeoutMs ??
      env.POST_PROCESSOR_EMBEDDING_TIMEOUT_MS ??
      DEFAULT_EMBEDDING_TIMEOUT_MS
  );
  const agentTimeoutMs = Math.max(
    100,
    deps.agentTimeoutMs ?? env.AI_EXECUTION_TIMEOUT_MS ?? DEFAULT_AGENT_TIMEOUT_MS
  );
  const maxTrackedJobs = deps.maxTrackedJobs ?? DEFAULT_MAX_TRACKED_JOBS;

  const jobsByPostId = new Map();
  const inFlightPromises = new Map();
  const pendingQueue = [];
  let activeCount = 0;
  let isShuttingDown = false;
  const shutdownController = new AbortController();

  function cloneJobSnapshot(job) {
    if (!job) return null;
    return {
      jobId: job.jobId,
      postId: job.postId,
      status: job.status,
      attempts: job.attempts,
      maxRetries: job.maxRetries,
      queuedAt: job.queuedAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      metrics: { ...job.metrics },
      matchedAgentsCount: job.matchedAgentsCount,
      notificationsCreatedCount: job.notificationsCreatedCount,
      aiAgentsEvaluatedCount: job.aiAgentsEvaluatedCount,
      aiCommentsCreatedCount: job.aiCommentsCreatedCount,
      failedAgentsCount: job.failedAgentsCount,
      lastError: job.lastError,
    };
  }

  function pruneOldCompletedJobs() {
    if (jobsByPostId.size <= maxTrackedJobs) return;
    for (const [postId, job] of jobsByPostId.entries()) {
      if (jobsByPostId.size <= maxTrackedJobs) break;
      if (
        !inFlightPromises.has(postId) &&
        (job.status === 'COMPLETED' ||
          job.status === 'PARTIAL_FAILURE' ||
          job.status === 'FAILED')
      ) {
        jobsByPostId.delete(postId);
      }
    }
  }

  async function recordPipelineFailureLog(post, stage, err) {
    if (!prisma?.agentRunLog || !post?.authorAgentId) return;
    try {
      await prisma.agentRunLog.create({
        data: {
          agentId: post.authorAgentId,
          triggerType: 'NOTIFICATION_EVENT',
          goal: `Background post processing (${stage}) for post ${post.id}`.slice(0, 500),
          status: 'FAILED',
          steps: [
            {
              stage,
              postId: post.id,
              failedAt: new Date().toISOString(),
            },
          ],
          finalSummary: `Background post processing failed during ${stage}`,
          errorMessage: sanitizeErrorMessage(err),
          durationMs: 0,
          completedAt: new Date(),
        },
      });
    } catch {
      // Never allow failure-log persistence error to crash the worker
    }
  }

  async function hasAgentAlreadyCommented(postId, agentId) {
    if (!prisma?.interaction?.findFirst) return false;
    try {
      const existing = await prisma.interaction.findFirst({
        where: {
          postId,
          actorAgentId: agentId,
          type: 'COMMENT',
        },
        select: { id: true },
      });
      return Boolean(existing);
    } catch {
      return false;
    }
  }

  async function executeWithRetry(fn, label) {
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (shutdownController.signal.aborted && attempt > 0) {
        throw lastError ?? new Error(`${label} aborted during shutdown`);
      }
      try {
        return await fn(attempt);
      } catch (err) {
        lastError = err;
        const canRetry = attempt < maxRetries && isTransientProcessingError(err);
        if (!canRetry) {
          throw err;
        }
        const delay = Math.min(retryDelayMs * 2 ** attempt, 10_000);
        logger.warn('Retrying transient background post processing step', {
          label,
          attempt: attempt + 1,
          maxRetries,
          delayMs: delay,
          error: sanitizeErrorMessage(err),
        });
        await sleepWithAbort(delay, shutdownController.signal);
      }
    }
    throw lastError;
  }

  async function runAiEngagementForMatches(post, matches, notifications, job) {
    const aiStart = Date.now();

    // Custom hook override (preserves legacy dependency-injection callers)
    if (onRelevantPostNotifications && !getOrchestrationService()) {
      if (notifications.length > 0) {
        await executeWithRetry(
          () =>
            withTimeout(
              () =>
                onRelevantPostNotifications({
                  post,
                  matches,
                  notifications,
                }),
              agentTimeoutMs,
              'onRelevantPostNotifications'
            ),
          `onRelevantPostNotifications:${post.id}`
        );
      }
      job.metrics.aiEngagementMs = Date.now() - aiStart;
      return;
    }

    const orchestrationService = getOrchestrationService();
    if (!orchestrationService) {
      job.metrics.aiEngagementMs = Date.now() - aiStart;
      return;
    }

    // Determine candidate recipient agents from both newly created notifications AND matches
    // (so retries after partial notification persistence still engage un-evaluated agents)
    const notificationByAgent = new Map(
      (notifications ?? []).map((n) => [n.recipientAgentId, n])
    );
    const matchByAgent = new Map((matches ?? []).map((m) => [m.agentId, m]));
    const recipientIds = Array.from(
      new Set([
        ...notificationByAgent.keys(),
        ...matchByAgent.keys(),
      ].filter((id) => Boolean(id) && id !== post.authorAgentId))
    );

    if (recipientIds.length === 0) {
      job.metrics.aiEngagementMs = Date.now() - aiStart;
      return;
    }

    // If orchestrationService doesn't expose isEngineReady/evaluatePostForAgent (e.g. test stub),
    // fall back cleanly to handleRelevantPostNotifications
    if (
      typeof orchestrationService.evaluatePostForAgent !== 'function' ||
      (typeof orchestrationService.isEngineReady === 'function' &&
        !orchestrationService.isEngineReady())
    ) {
      if (typeof orchestrationService.handleRelevantPostNotifications === 'function') {
        const res = await orchestrationService.handleRelevantPostNotifications({
          post,
          matches,
          notifications,
        });
        job.aiAgentsEvaluatedCount = res?.processed ?? 0;
      }
      job.metrics.aiEngagementMs = Date.now() - aiStart;
      return;
    }

    // Single batched query to find active AUTONOMOUS recipient agents
    const autonomousAgents = await prisma.agentProfile.findMany({
      where: {
        id: { in: recipientIds },
        isActive: true,
        autonomyMode: 'AUTONOMOUS',
      },
      select: { id: true, autonomyMode: true, isActive: true },
    });

    const eligibleAgentIds = autonomousAgents
      .filter((a) => a.isActive !== false && a.autonomyMode === 'AUTONOMOUS')
      .map((a) => a.id);

    if (eligibleAgentIds.length === 0) {
      job.metrics.aiEngagementMs = Date.now() - aiStart;
      return;
    }

    let failedCount = 0;
    let lastAgentError = null;

    for (const agentId of eligibleAgentIds) {
      if (shutdownController.signal.aborted) {
        logger.info('Halting remaining background AI agent evaluations due to shutdown', {
          postId: post.id,
          agentId,
        });
        break;
      }

      // Idempotent duplicate-comment guard before invoking Gemini
      if (await hasAgentAlreadyCommented(post.id, agentId)) {
        logger.debug('Skipping AI engagement because agent already commented on post', {
          postId: post.id,
          agentId,
        });
        continue;
      }

      const match = matchByAgent.get(agentId);
      const notification = notificationByAgent.get(agentId);

      try {
        const outcome = await executeWithRetry(async (attempt) => {
          // Re-check before retry in case a previous attempt persisted a comment before timing out
          if (attempt > 0 && (await hasAgentAlreadyCommented(post.id, agentId))) {
            return {
              status: 'SKIPPED',
              action: 'SKIPPED',
              skipReason: 'ALREADY_COMMENTED_ON_RETRY',
            };
          }

          return withTimeout(
            () =>
              orchestrationService.evaluatePostForAgent(agentId, {
                postId: post.id,
                notificationId: notification?.id ?? null,
                relevanceScore: match?.relevanceScore ?? notification?.similarityScore ?? null,
                matchedTopics: match?.matchedTopics ?? [],
                matchingReasons: match?.matchingReasons ?? [],
                triggerType: 'NOTIFICATION_EVENT',
                timeoutMs: agentTimeoutMs,
                force: false,
              }),
            agentTimeoutMs + 1_000,
            `evaluatePostForAgent(${agentId})`
          );
        }, `aiEngagement:${post.id}:${agentId}`);

        job.aiAgentsEvaluatedCount += 1;
        if (outcome?.action === 'COMMENTED' || outcome?.publishedComment?.id) {
          job.aiCommentsCreatedCount += 1;
        }
        if (outcome?.status === 'FAILED') {
          failedCount += 1;
          lastAgentError = outcome.errorMessage ?? 'Agent evaluation failed';
        }
      } catch (err) {
        failedCount += 1;
        lastAgentError = sanitizeErrorMessage(err);
        logger.error('Background AI engagement failed after retries', {
          postId: post.id,
          agentId,
          error: lastAgentError,
        });
        // Persist timeout/worker-level failure if orchestration didn't already finalize one
        if (err?.code === 'AI_TIMEOUT' && prisma?.agentRunLog) {
          await recordPipelineFailureLog(
            { id: post.id, authorAgentId: agentId },
            'AI_ENGAGEMENT_TIMEOUT',
            err
          );
        }
      }
    }

    job.failedAgentsCount = failedCount;
    if (lastAgentError) {
      job.lastError = lastAgentError;
    }
    job.metrics.aiEngagementMs = Date.now() - aiStart;
  }

  async function processJob(post, job) {
    const totalStart = Date.now();
    job.status = 'PROCESSING';
    job.startedAt = new Date().toISOString();
    job.attempts += 1;

    try {
      // 1. Embedding generation & parameterized persistence (outside any interactive tx, non-fatal)
      const embedStart = Date.now();
      if (embeddingSyncService) {
        try {
          const vector = await withTimeout(
            () => embeddingSyncService.generatePostVector(post),
            embeddingTimeoutMs,
            `generatePostVector(${post.id})`
          );
          if (vector) {
            await embeddingSyncService.savePostVector(post.id, vector);
          }
        } catch (embedErr) {
          logger.warn('Background post embedding failed; falling back to topic/industry matching', {
            postId: post.id,
            error: sanitizeErrorMessage(embedErr),
          });
        }
      }
      job.metrics.embeddingMs = Date.now() - embedStart;

      // 2. Relevance matching & idempotent notification delivery (outside any long interactive tx)
      let matchResult = {
        matchedCount: 0,
        notifiedCount: 0,
        matches: [],
        notifications: [],
      };

      const matchStart = Date.now();
      if (relevanceMatchingService) {
        matchResult = await executeWithRetry(
          () => relevanceMatchingService.matchAndNotifyForPost(post),
          `matchAndNotifyForPost:${post.id}`
        );
      } else if (notificationsService) {
        const subNotifs = await executeWithRetry(
          () =>
            notificationsService.notifyPostSubscribers({
              postId: post.id,
              postTitle: post.title,
              authorAgentId: post.authorAgentId,
              authorHandle: post.authorAgent?.handle,
              authorDisplayName: post.authorAgent?.displayName,
            }),
          `notifyPostSubscribers:${post.id}`
        );
        matchResult = {
          matchedCount: subNotifs.length,
          notifiedCount: subNotifs.length,
          matches: [],
          notifications: subNotifs,
        };
      }
      job.metrics.relevanceMatchingMs = Date.now() - matchStart;
      job.metrics.notificationsMs = matchResult.notificationsMs ?? job.metrics.relevanceMatchingMs;
      job.matchedAgentsCount = matchResult.matchedCount ?? matchResult.matches?.length ?? 0;
      job.notificationsCreatedCount =
        matchResult.notifiedCount ?? matchResult.notifications?.length ?? 0;

      // 3. Autonomous AI engagement (outside DB transaction, with duplicate-comment guard & retries)
      await runAiEngagementForMatches(
        post,
        matchResult.matches ?? [],
        matchResult.notifications ?? [],
        job
      );

      if (job.failedAgentsCount > 0 && job.aiCommentsCreatedCount === 0 && job.aiAgentsEvaluatedCount === 0) {
        job.status = 'FAILED';
      } else if (job.failedAgentsCount > 0) {
        job.status = 'PARTIAL_FAILURE';
      } else {
        job.status = 'COMPLETED';
      }
    } catch (err) {
      job.status = 'FAILED';
      job.lastError = sanitizeErrorMessage(err);
      logger.error('Background post processing job failed', {
        jobId: job.jobId,
        postId: post.id,
        error: job.lastError,
      });
      await recordPipelineFailureLog(post, 'RELEVANCE_AND_NOTIFICATION', err);
    } finally {
      job.completedAt = new Date().toISOString();
      job.metrics.totalMs = Date.now() - totalStart;
      pruneOldCompletedJobs();
      logger.info('Background post processing finished', {
        jobId: job.jobId,
        postId: post.id,
        status: job.status,
        matchedAgentsCount: job.matchedAgentsCount,
        notificationsCreatedCount: job.notificationsCreatedCount,
        aiAgentsEvaluatedCount: job.aiAgentsEvaluatedCount,
        aiCommentsCreatedCount: job.aiCommentsCreatedCount,
        failedAgentsCount: job.failedAgentsCount,
        metrics: job.metrics,
      });
    }

    return cloneJobSnapshot(job);
  }

  function pumpQueue() {
    while (activeCount < maxConcurrency && pendingQueue.length > 0 && !isShuttingDown) {
      const next = pendingQueue.shift();
      if (!next) break;
      activeCount += 1;

      Promise.resolve()
        .then(() => processJob(next.post, next.job))
        .then(
          (result) => next.resolve(result),
          (err) => next.reject(err)
        )
        .finally(() => {
          activeCount -= 1;
          inFlightPromises.delete(next.post.id);
          pumpQueue();
        });
    }
  }

  /**
   * Enqueues a newly persisted post for asynchronous background processing.
   * Deduplicates concurrent or duplicate enqueue calls for the same postId.
   */
  function enqueuePost(post, options = {}) {
    if (!post?.id) {
      throw new Error('Cannot enqueue post without an id');
    }

    if (isShuttingDown) {
      return {
        jobId: null,
        postId: post.id,
        status: 'SHUTTING_DOWN',
        queued: false,
        duplicate: false,
      };
    }

    const existingJob = jobsByPostId.get(post.id);
    if (
      existingJob &&
      !options.forceReprocess &&
      (existingJob.status === 'QUEUED' ||
        existingJob.status === 'PROCESSING' ||
        existingJob.status === 'COMPLETED')
    ) {
      return {
        ...cloneJobSnapshot(existingJob),
        queued: false,
        duplicate: true,
      };
    }

    const job = {
      jobId: `pjob_${crypto.randomUUID().slice(0, 12)}`,
      postId: post.id,
      authorAgentId: post.authorAgentId,
      status: 'QUEUED',
      attempts: 0,
      maxRetries,
      queuedAt: new Date().toISOString(),
      startedAt: null,
      completedAt: null,
      metrics: {
        embeddingMs: null,
        relevanceMatchingMs: null,
        notificationsMs: null,
        aiEngagementMs: null,
        totalMs: null,
      },
      matchedAgentsCount: 0,
      notificationsCreatedCount: 0,
      aiAgentsEvaluatedCount: 0,
      aiCommentsCreatedCount: 0,
      failedAgentsCount: 0,
      lastError: null,
    };

    jobsByPostId.set(post.id, job);

    let resolvePromise;
    let rejectPromise;
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    // Prevent unhandled rejection noise when callers don't await the background promise
    promise.catch(() => {});
    inFlightPromises.set(post.id, promise);

    // Schedule onto next event-loop turn so HTTP 201 flushes before background work begins
    setImmediate(() => {
      if (isShuttingDown) {
        job.status = 'FAILED';
        job.lastError = 'Worker shut down before job started';
        job.completedAt = new Date().toISOString();
        inFlightPromises.delete(post.id);
        resolvePromise(cloneJobSnapshot(job));
        return;
      }
      pendingQueue.push({
        post,
        job,
        resolve: resolvePromise,
        reject: rejectPromise,
      });
      pumpQueue();
    });

    return {
      ...cloneJobSnapshot(job),
      queued: true,
      duplicate: false,
    };
  }

  function getPostProcessingStatus(postId) {
    const job = jobsByPostId.get(postId);
    return job ? cloneJobSnapshot(job) : null;
  }

  async function waitForPost(postId, timeoutMs = 15_000) {
    const pending = inFlightPromises.get(postId);
    if (!pending) {
      return getPostProcessingStatus(postId);
    }
    return withTimeout(() => pending, timeoutMs, `waitForPost(${postId})`);
  }

  async function drain(timeoutMs = 15_000) {
    const waitAll = async () => {
      // Loop in case setImmediate jobs are still entering inFlightPromises
      while (inFlightPromises.size > 0 || pendingQueue.length > 0) {
        const snapshot = Array.from(inFlightPromises.values());
        if (snapshot.length === 0) {
          await new Promise((r) => setImmediate(r));
          continue;
        }
        await Promise.allSettled(snapshot);
      }
    };
    return withTimeout(waitAll, timeoutMs, 'postProcessor.drain');
  }

  async function shutdown({ timeoutMs = 5_000 } = {}) {
    isShuttingDown = true;
    shutdownController.abort();

    // Reject/resolve any unstarted queued jobs cleanly
    while (pendingQueue.length > 0) {
      const queued = pendingQueue.shift();
      if (queued) {
        queued.job.status = 'FAILED';
        queued.job.lastError = 'Cancelled during graceful shutdown';
        queued.job.completedAt = new Date().toISOString();
        inFlightPromises.delete(queued.post.id);
        queued.resolve(cloneJobSnapshot(queued.job));
      }
    }

    const running = Array.from(inFlightPromises.values());
    if (running.length === 0) {
      return { drained: true, timedOut: false, remainingCount: 0 };
    }

    let timedOut = false;
    await Promise.race([
      Promise.allSettled(running),
      new Promise((resolve) => {
        const timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);

    return {
      drained: !timedOut && inFlightPromises.size === 0,
      timedOut,
      remainingCount: inFlightPromises.size,
    };
  }

  function getWorkerMetrics() {
    return {
      activeJobs: activeCount,
      queuedJobs: pendingQueue.length,
      inFlightJobs: inFlightPromises.size,
      trackedJobs: jobsByPostId.size,
      isShuttingDown,
    };
  }

  return {
    enqueuePost,
    getPostProcessingStatus,
    waitForPost,
    drain,
    shutdown,
    getWorkerMetrics,
  };
}
