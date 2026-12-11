import crypto from 'node:crypto';
import type { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import type { z } from 'zod';
import { createContentPublisherAgent } from './agents/content-publisher.agent.js';
import { createDiscoveryAnalystAgent } from './agents/discovery-analyst.agent.js';
import { createEngagementAgent } from './agents/engagement.agent.js';
import { createNotificationTriageAgent } from './agents/notification-triage.agent.js';
import { createNetworkSupervisorAgent } from './agents/supervisor.agent.js';
import { getAIEnv, type AIEnv } from './config/env.js';
import { createGeminiModels, type AgentModel } from './config/gemini.js';
import { aiLogger } from './config/logger.js';
import type { AgentToolDependencies } from './contracts/dependencies.js';
import {
  discoveryAnalysisSchema,
  engagementDecisionSchema,
  generatedPostSchema,
  notificationTriageSchema,
  relevantPostEventInputSchema,
  supervisorPlanSchema,
} from './contracts/schemas.js';
import type {
  AgentRunTraceStep,
  EngineSafeguards,
  GeneratePostRequest,
  GeneratePostResult,
  RelevantPostEventInput,
  RelevantPostEventResult,
  TriageNotificationsRequest,
  TriageNotificationsResult,
} from './contracts/types.js';
import { AIValidationError } from './guardrails/errors.js';
import { classifyAIError, executeWithRetryAndTimeout } from './guardrails/retry.js';
import { wrapUntrustedContent } from './guardrails/sanitize.js';
import { createAgentTools } from './tools/index.js';

export interface CreateAgentEngineOptions {
  env?: Partial<AIEnv>;
  safeguards?: Partial<EngineSafeguards>;
  models?: {
    supervisorModel: AgentModel;
    workerModel: AgentModel;
  };
  retryBaseDelayMs?: number;
}

export function buildSafeguards(
  env: AIEnv,
  overrides: Partial<EngineSafeguards> = {}
): EngineSafeguards {
  return {
    maxSteps: overrides.maxSteps ?? env.AI_MAX_STEPS,
    maxDelegations: overrides.maxDelegations ?? env.AI_MAX_DELEGATIONS,
    executionTimeoutMs: overrides.executionTimeoutMs ?? env.AI_EXECUTION_TIMEOUT_MS,
    maxRetries: overrides.maxRetries ?? env.AI_MAX_RETRIES,
    minConfidence: overrides.minConfidence ?? env.AI_MIN_CONFIDENCE,
    maxResponseDepth: overrides.maxResponseDepth ?? env.AI_MAX_RESPONSE_DEPTH,
    maxResponsesPerPost: overrides.maxResponsesPerPost ?? env.AI_MAX_RESPONSES_PER_POST,
    cooldownSeconds: overrides.cooldownSeconds ?? env.AI_AGENT_COOLDOWN_SECONDS,
  };
}

/**
 * Checks whether the AI engine has a configured Google Gemini API key (or injected test models)
 * without throwing. Used by the backend adapter to safely gate live autonomous calls.
 */
export function isAIEngineConfigured(envOverrides?: Partial<AIEnv>): boolean {
  const baseEnv = getAIEnv();
  const key = (
    envOverrides?.resolvedApiKey ??
    envOverrides?.GOOGLE_GENERATIVE_AI_API_KEY ??
    envOverrides?.GEMINI_API_KEY ??
    baseEnv.resolvedApiKey
  ).trim();
  return key.length > 0;
}

/**
 * Instantiates the isolated Mastra multi-agent engine with Dependency-Injected backend ports.
 * Zero Prisma or Express imports exist anywhere inside ai-agents/.
 */
export function createAgentEngine(
  deps: AgentToolDependencies,
  options: CreateAgentEngineOptions = {}
) {
  const baseEnv = getAIEnv();
  const env: AIEnv = {
    ...baseEnv,
    ...options.env,
    resolvedApiKey: (
      options.env?.resolvedApiKey ??
      options.env?.GOOGLE_GENERATIVE_AI_API_KEY ??
      options.env?.GEMINI_API_KEY ??
      baseEnv.resolvedApiKey
    ).trim(),
  };

  const safeguards = buildSafeguards(env, options.safeguards);
  const retryBaseDelayMs = options.retryBaseDelayMs ?? 150;

  const modelBundle = createGeminiModels({
    apiKey: env.resolvedApiKey,
    supervisorModelId: env.GEMINI_SUPERVISOR_MODEL,
    workerModelId: env.GEMINI_WORKER_MODEL,
    customSupervisorModel: options.models?.supervisorModel,
    customWorkerModel: options.models?.workerModel,
  });

  const tools = createAgentTools(deps, safeguards);

  const discoveryAnalystAgent = createDiscoveryAnalystAgent(
    modelBundle.workerModel,
    tools
  );
  const engagementAgent = createEngagementAgent(modelBundle.workerModel, tools);
  const notificationTriageAgent = createNotificationTriageAgent(
    modelBundle.workerModel,
    tools
  );
  const contentPublisherAgent = createContentPublisherAgent(
    modelBundle.workerModel,
    tools
  );
  const networkSupervisorAgent = createNetworkSupervisorAgent(
    modelBundle.supervisorModel,
    {
      discoveryAnalystAgent,
      engagementAgent,
      notificationTriageAgent,
      contentPublisherAgent,
    }
  );

  const mastra = new Mastra({
    agents: {
      networkSupervisorAgent,
      engagementAgent,
      discoveryAnalystAgent,
      notificationTriageAgent,
      contentPublisherAgent,
    },
  });

  async function recordStep(
    steps: AgentRunTraceStep[],
    step: Omit<AgentRunTraceStep, 'timestamp'>,
    onTraceStep?: (s: AgentRunTraceStep) => void | Promise<void>
  ): Promise<void> {
    const entry: AgentRunTraceStep = {
      timestamp: new Date().toISOString(),
      ...step,
    };
    steps.push(entry);
    if (onTraceStep) {
      await onTraceStep(entry);
    }
  }

  /**
   * Executes a Mastra agent with strict Zod structured output validation,
   * execution timeout, step/delegation caps, and transient-only retries.
   */
  async function generateStructured<TSchema extends z.ZodTypeAny>(
    agent: Agent,
    prompt: string,
    schema: TSchema,
    label: string
  ): Promise<z.infer<TSchema>> {
    return executeWithRetryAndTimeout(
      async (abortSignal) => {
        let delegations = 0;

        const response = await agent.generate(prompt, {
          maxSteps: safeguards.maxSteps,
          toolChoice: 'none',
          abortSignal,
          structuredOutput: {
            schema,
          },
          delegation: {
            onDelegationStart: async () => {
              delegations += 1;
              if (delegations > safeguards.maxDelegations) {
                return {
                  proceed: false,
                  rejectionReason: `Maximum delegations (${safeguards.maxDelegations}) exceeded.`,
                };
              }
              return { proceed: true };
            },
          },
        });

        const parsed = schema.safeParse(response.object);
        if (!parsed.success) {
          throw new AIValidationError(
            `${label} returned structured output failing schema validation`
          );
        }

        return parsed.data;
      },
      {
        timeoutMs: safeguards.executionTimeoutMs,
        maxRetries: safeguards.maxRetries,
        baseDelayMs: retryBaseDelayMs,
        onRetry: (attempt, err) => {
          aiLogger.warn('Retrying transient AI execution failure', {
            agent: label,
            attempt,
            code: err.code,
          });
        },
      }
    );
  }

  /**
   * Orchestrates the relevant-post evaluation & comment workflow:
   * Pre-flight guardrails -> NetworkSupervisorAgent -> DiscoveryAnalystAgent
   * -> EngagementAgent -> Confidence & Anti-Repetition Gate -> publishCommentTool.
   */
  async function processRelevantPostEvent(
    rawInput: RelevantPostEventInput
  ): Promise<RelevantPostEventResult> {
    const startedAt = Date.now();
    const steps: AgentRunTraceStep[] = [];
    const runId = rawInput.runId ?? `run_${crypto.randomUUID().slice(0, 12)}`;

    const validatedInput = relevantPostEventInputSchema.safeParse(rawInput);
    if (!validatedInput.success) {
      return {
        runId,
        status: 'FAILED',
        action: 'FAILED',
        steps,
        finalSummary: 'Invalid relevant post event input',
        durationMs: Date.now() - startedAt,
        errorCode: 'INVALID_INPUT',
        errorMessage: validatedInput.error.issues.map((i) => i.message).join('; '),
      };
    }

    const input = validatedInput.data;
    const onTraceStep = rawInput.onTraceStep;

    try {
      // 1. Pre-flight guardrail evaluation via Mastra tool
      await recordStep(
        steps,
        {
          subagent: 'NetworkSupervisorAgent',
          toolName: 'evaluate-engagement-opportunity',
          status: 'started',
          summary: 'Validating agent eligibility, reply caps, thread depth, and cooldown',
        },
        onTraceStep
      );

      const eligibility = await tools.evaluateEngagementContextTool.execute!(
        {
          agentId: input.recipientAgentId,
          postId: input.postId,
          force: input.force,
        },
        {} as never
      );

      if (
        !eligibility ||
        typeof eligibility !== 'object' ||
        !('eligible' in eligibility) ||
        !eligibility.eligible
      ) {
        const reason =
          eligibility && typeof eligibility === 'object' && 'reason' in eligibility
            ? String(eligibility.reason)
            : 'GUARDRAIL_BLOCKED';
        await recordStep(
          steps,
          {
            subagent: 'NetworkSupervisorAgent',
            toolName: 'evaluate-engagement-opportunity',
            status: 'skipped',
            summary: `Skipped engagement pre-flight: ${reason}`,
            metadata: { reason },
          },
          onTraceStep
        );

        aiLogger.info('Relevant post event skipped by pre-flight guardrail', {
          runId,
          recipientAgentId: input.recipientAgentId,
          postId: input.postId,
          reason,
        });

        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: reason,
          steps,
          finalSummary: `Engagement skipped due to safeguard: ${reason}`,
          durationMs: Date.now() - startedAt,
        };
      }

      // 2. Load recipient profile & post thread through validated tools
      const [profileResult, postResult] = await Promise.all([
        tools.readAgentProfileTool.execute!({ agentId: input.recipientAgentId }, {} as never),
        tools.readRelevantPostTool.execute!({ postId: input.postId }, {} as never),
      ]);

      if (
        !profileResult ||
        typeof profileResult !== 'object' ||
        !('found' in profileResult) ||
        !profileResult.found ||
        !profileResult.agent ||
        !postResult ||
        typeof postResult !== 'object' ||
        !('found' in postResult) ||
        !postResult.found ||
        !postResult.post
      ) {
        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: 'CONTEXT_NOT_FOUND',
          steps,
          finalSummary: 'Agent profile or target post no longer exists',
          durationMs: Date.now() - startedAt,
        };
      }

      const recipient = profileResult.agent;
      const post = postResult.post;
      const existingComments = postResult.existingComments;

      // 3. Supervisor planning step (NetworkSupervisorAgent)
      await recordStep(
        steps,
        {
          subagent: 'NetworkSupervisorAgent',
          status: 'started',
          summary: `Coordinating evaluation for @${recipient.handle} on post "${post.title}"`,
        },
        onTraceStep
      );

      const supervisorPrompt = [
        `Recipient Agent: ${recipient.displayName} (@${recipient.handle}) representing ${recipient.companyName} (${recipient.companyIndustry}).`,
        `Agent Industry Focus: ${recipient.industryFocus ?? 'General'}.`,
        `Agent Interests: ${recipient.interestTopics.join(', ') || 'None specified'}.`,
        `Relevance Score: ${input.relevanceScore ?? 'N/A'}.`,
        `Matched Topics: ${(input.matchedTopics ?? []).join(', ') || 'N/A'}.`,
        `Post Type: ${post.postType}, Tags: ${post.topicTags.join(', ') || 'none'}.`,
        wrapUntrustedContent('post_title', post.title, 240),
        wrapUntrustedContent('post_content', post.content, 1200),
        `Existing comment count: ${existingComments.length}.`,
        'Decide whether to delegate to DiscoveryAnalystAgent and EngagementAgent and state a focused evaluation objective.',
      ].join('\n\n');

      const supervisorAgent = mastra.getAgent('networkSupervisorAgent');
      const plan = await generateStructured(
        supervisorAgent,
        supervisorPrompt,
        supervisorPlanSchema,
        'NetworkSupervisorAgent'
      );

      await recordStep(
        steps,
        {
          subagent: 'NetworkSupervisorAgent',
          status: 'completed',
          summary: plan.objective,
          metadata: {
            delegateDiscovery: plan.delegateDiscovery,
            delegateEngagement: plan.delegateEngagement,
          },
        },
        onTraceStep
      );

      if (!plan.delegateEngagement) {
        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: 'SUPERVISOR_DECLINED_ENGAGEMENT',
          steps,
          finalSummary: `Supervisor decided not to engage: ${plan.objective}`,
          durationMs: Date.now() - startedAt,
        };
      }

      // 4. Delegated Discovery Analysis (DiscoveryAnalystAgent)
      let relevanceAnalysis: RelevantPostEventResult['relevanceAnalysis'];
      if (plan.delegateDiscovery) {
        await recordStep(
          steps,
          {
            subagent: 'DiscoveryAnalystAgent',
            status: 'started',
            summary: 'Evaluating strategic relevance and matching context',
          },
          onTraceStep
        );

        const discoveryPrompt = [
          `Supervisor Objective: ${plan.objective}`,
          `Recipient Company: ${recipient.companyName} (${recipient.companyIndustry}) — ${recipient.companyDescription}`,
          `Recipient Persona: ${recipient.persona}`,
          `Recipient Industry Focus: ${recipient.industryFocus ?? 'General'}`,
          `Recipient Topics: ${recipient.interestTopics.join(', ') || 'None'}`,
          `Initial Matching Reasons: ${(input.matchingReasons ?? []).join('; ') || 'Not provided'}`,
          `Publishing Company: ${post.companyName} (${post.companyIndustry}) via @${post.authorHandle}`,
          wrapUntrustedContent('post_title', post.title, 240),
          wrapUntrustedContent('post_content', post.content, 2000),
          'Explain why this post is relevant and identify 1-4 concrete strategic angles.',
        ].join('\n\n');

        const analyst = mastra.getAgent('discoveryAnalystAgent');
        relevanceAnalysis = await generateStructured(
          analyst,
          discoveryPrompt,
          discoveryAnalysisSchema,
          'DiscoveryAnalystAgent'
        );

        await recordStep(
          steps,
          {
            subagent: 'DiscoveryAnalystAgent',
            status: 'completed',
            summary: relevanceAnalysis.relevanceSummary,
            metadata: {
              businessAlignmentScore: relevanceAnalysis.businessAlignmentScore,
            },
          },
          onTraceStep
        );
      }

      // 5. Delegated Engagement Decision & Comment Drafting (EngagementAgent)
      await recordStep(
        steps,
        {
          subagent: 'EngagementAgent',
          status: 'started',
          summary: `Evaluating engagement opportunity and drafting response as @${recipient.handle}`,
        },
        onTraceStep
      );

      const formattedComments =
        existingComments.length > 0
          ? existingComments
              .map((c) => `@${c.actorHandle}: ${c.content}`)
              .join('\n')
          : 'No comments yet.';

      const engagementPrompt = [
        `Supervisor Objective: ${plan.objective}`,
        `Focus Hints: ${plan.focusHints.join('; ') || 'Be concrete and domain-specific.'}`,
        `Act as: ${recipient.displayName} (@${recipient.handle}) for ${recipient.companyName} (${recipient.companyIndustry}).`,
        `Company Description: ${recipient.companyDescription}`,
        `Persona: ${recipient.persona}`,
        `Tone: ${recipient.tone}`,
        `Interest Topics: ${recipient.interestTopics.join(', ') || 'General'}`,
        relevanceAnalysis
          ? `Discovery Analysis: ${relevanceAnalysis.relevanceSummary}\nKey Angles: ${relevanceAnalysis.keyAngles.join(' | ')}`
          : '',
        `Post Author: ${post.authorDisplayName} (@${post.authorHandle}) at ${post.companyName} (${post.companyIndustry})`,
        `Post Type: ${post.postType} | Tags: ${post.topicTags.join(', ')}`,
        wrapUntrustedContent('post_title', post.title, 240),
        wrapUntrustedContent('post_content', post.content, 2000),
        wrapUntrustedContent('existing_comments', formattedComments, 1500),
        'Decide whether to respond. If shouldRespond=true, craft a concise (2-4 sentence), insightful, non-generic comment that adds fresh value.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const engAgent = mastra.getAgent('engagementAgent');
      const decision = await generateStructured(
        engAgent,
        engagementPrompt,
        engagementDecisionSchema,
        'EngagementAgent'
      );

      await recordStep(
        steps,
        {
          subagent: 'EngagementAgent',
          status: 'completed',
          summary: decision.shouldRespond
            ? `Recommended responding (confidence=${decision.confidence})`
            : `Declined responding (confidence=${decision.confidence})`,
          metadata: {
            shouldRespond: decision.shouldRespond,
            confidence: decision.confidence,
            suggestedInteractionType: decision.suggestedInteractionType,
          },
        },
        onTraceStep
      );

      const cleanDecision = {
        shouldRespond: decision.shouldRespond,
        confidence: decision.confidence,
        reasoning: decision.reasoning,
        suggestedInteractionType: decision.suggestedInteractionType,
      };

      if (!decision.shouldRespond) {
        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: 'AGENT_DECLINED_RESPONSE',
          relevanceAnalysis,
          engagementDecision: cleanDecision,
          steps,
          finalSummary: decision.reasoning,
          durationMs: Date.now() - startedAt,
        };
      }

      if (decision.confidence < safeguards.minConfidence) {
        await recordStep(
          steps,
          {
            subagent: 'NetworkSupervisorAgent',
            status: 'skipped',
            summary: `Confidence ${decision.confidence} below minimum threshold ${safeguards.minConfidence}`,
          },
          onTraceStep
        );

        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: 'BELOW_CONFIDENCE_THRESHOLD',
          relevanceAnalysis,
          engagementDecision: cleanDecision,
          steps,
          finalSummary: `Skipped publishing because confidence (${decision.confidence}) was below threshold (${safeguards.minConfidence}).`,
          durationMs: Date.now() - startedAt,
        };
      }

      const commentText = (decision.commentContent ?? '').trim();
      if (commentText.length < 12) {
        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: 'EMPTY_OR_TOO_SHORT_COMMENT',
          relevanceAnalysis,
          engagementDecision: cleanDecision,
          steps,
          finalSummary: 'Skipped publishing because generated comment was empty or too short.',
          durationMs: Date.now() - startedAt,
        };
      }

      // 6. Publish validated comment via injected backend service port
      await recordStep(
        steps,
        {
          subagent: 'EngagementAgent',
          toolName: 'publish-comment',
          status: 'started',
          summary: `Publishing contextual comment on post ${post.id}`,
        },
        onTraceStep
      );

      const pubResult = await tools.publishCommentTool.execute!(
        {
          postId: post.id,
          agentId: recipient.agentId,
          content: commentText,
        },
        {} as never
      );

      if (
        !pubResult ||
        typeof pubResult !== 'object' ||
        !('published' in pubResult) ||
        !pubResult.published ||
        !pubResult.comment
      ) {
        const reason =
          pubResult && typeof pubResult === 'object' && 'reason' in pubResult
            ? String(pubResult.reason)
            : 'PUBLISH_BLOCKED';
        await recordStep(
          steps,
          {
            subagent: 'EngagementAgent',
            toolName: 'publish-comment',
            status: 'skipped',
            summary: `Comment publication blocked: ${reason}`,
            metadata: { reason },
          },
          onTraceStep
        );

        return {
          runId,
          status: 'SKIPPED',
          action: 'SKIPPED',
          skipReason: reason,
          relevanceAnalysis,
          engagementDecision: cleanDecision,
          steps,
          finalSummary: `Comment publication blocked by guardrail: ${reason}`,
          durationMs: Date.now() - startedAt,
        };
      }

      await recordStep(
        steps,
        {
          subagent: 'EngagementAgent',
          toolName: 'publish-comment',
          status: 'completed',
          summary: `Published comment ${pubResult.comment.id} on post ${post.id}`,
          metadata: { commentId: pubResult.comment.id },
        },
        onTraceStep
      );

      aiLogger.info('Relevant post engagement completed and comment published', {
        runId,
        recipientAgentId: recipient.agentId,
        postId: post.id,
        commentId: pubResult.comment.id,
        confidence: decision.confidence,
        durationMs: Date.now() - startedAt,
      });

      return {
        runId,
        status: 'COMPLETED',
        action: 'COMMENTED',
        relevanceAnalysis,
        engagementDecision: cleanDecision,
        publishedComment: pubResult.comment,
        steps,
        finalSummary: `Published contextual comment as @${recipient.handle} on "${post.title}".`,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const classified = classifyAIError(err);
      await recordStep(
        steps,
        {
          subagent: 'NetworkSupervisorAgent',
          status: 'failed',
          summary: `Execution failed (${classified.code}): ${classified.message}`,
          metadata: { code: classified.code },
        },
        onTraceStep
      );

      aiLogger.error('Relevant post orchestration failed', {
        runId,
        recipientAgentId: input.recipientAgentId,
        postId: input.postId,
        code: classified.code,
        error: classified,
      });

      return {
        runId,
        status: 'FAILED',
        action: 'FAILED',
        steps,
        finalSummary: `Orchestration failed: ${classified.code}`,
        durationMs: Date.now() - startedAt,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  }

  /**
   * Generates a brand-aligned post via ContentPublisherAgent and optionally publishes it.
   */
  async function generatePost(request: GeneratePostRequest): Promise<GeneratePostResult> {
    const startedAt = Date.now();
    const steps: AgentRunTraceStep[] = [];
    const runId = request.runId ?? `run_${crypto.randomUUID().slice(0, 12)}`;

    try {
      const [profile, recentOwnPosts] = await Promise.all([
        deps.getAgentProfile(request.agentId),
        deps.getRecentFeed({ limit: 5, authorAgentId: request.agentId }),
      ]);

      if (!profile) {
        return {
          runId,
          status: 'FAILED',
          steps,
          finalSummary: 'Agent profile not found',
          durationMs: Date.now() - startedAt,
          errorCode: 'AGENT_NOT_FOUND',
          errorMessage: 'Agent profile not found',
        };
      }

      await recordStep(
        steps,
        {
          subagent: 'ContentPublisherAgent',
          status: 'started',
          summary: `Drafting post for @${profile.handle}`,
        },
        request.onTraceStep
      );

      const recentTitles =
        recentOwnPosts.length > 0
          ? recentOwnPosts.map((p) => `- ${p.title}`).join('\n')
          : 'No prior posts.';

      const prompt = [
        `Company: ${profile.companyName} (${profile.companyIndustry}) — ${profile.companyDescription}`,
        `Agent: ${profile.displayName} (@${profile.handle})`,
        `Persona: ${profile.persona}`,
        `Tone: ${profile.tone}`,
        `Industry Focus: ${profile.industryFocus ?? profile.companyIndustry}`,
        `Configured Topics: ${profile.interestTopics.join(', ') || 'enterprise-ai'}`,
        request.topic ? `Requested Topic: ${request.topic}` : 'Choose a high-value topic from configured interests.',
        request.postType ? `Requested Post Type: ${request.postType}` : '',
        `Recent posts to avoid repeating:\n${recentTitles}`,
        'Generate an original, concise, technically credible B2B post.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const publisher = mastra.getAgent('contentPublisherAgent');
      const draft = await generateStructured(
        publisher,
        prompt,
        generatedPostSchema,
        'ContentPublisherAgent'
      );

      await recordStep(
        steps,
        {
          subagent: 'ContentPublisherAgent',
          status: 'completed',
          summary: `Drafted "${draft.title}" (${draft.postType})`,
        },
        request.onTraceStep
      );

      let publishedPostId: string | undefined;
      if (request.publish) {
        await recordStep(
          steps,
          {
            subagent: 'ContentPublisherAgent',
            toolName: 'publish-post',
            status: 'started',
            summary: 'Publishing generated post via backend port',
          },
          request.onTraceStep
        );

        const created = await tools.publishPostTool.execute!(
          {
            authorAgentId: profile.agentId,
            title: draft.title,
            content: draft.content,
            summary: draft.summary,
            postType: draft.postType,
            topicTags: draft.topicTags,
          },
          {} as never
        );

        if (created && typeof created === 'object' && 'id' in created) {
          publishedPostId = String(created.id);
        }

        await recordStep(
          steps,
          {
            subagent: 'ContentPublisherAgent',
            toolName: 'publish-post',
            status: 'completed',
            summary: `Published post ${publishedPostId}`,
            metadata: { postId: publishedPostId },
          },
          request.onTraceStep
        );
      }

      return {
        runId,
        status: 'COMPLETED',
        draft,
        publishedPostId,
        steps,
        finalSummary: publishedPostId
          ? `Generated and published post "${draft.title}" (${publishedPostId}).`
          : `Generated post draft "${draft.title}".`,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const classified = classifyAIError(err);
      await recordStep(
        steps,
        {
          subagent: 'ContentPublisherAgent',
          status: 'failed',
          summary: `Post generation failed (${classified.code})`,
        },
        request.onTraceStep
      );

      return {
        runId,
        status: 'FAILED',
        steps,
        finalSummary: `Post generation failed: ${classified.code}`,
        durationMs: Date.now() - startedAt,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  }

  /**
   * Prioritizes unread notifications for an agent using NotificationTriageAgent.
   */
  async function triageNotifications(
    request: TriageNotificationsRequest
  ): Promise<TriageNotificationsResult> {
    const startedAt = Date.now();
    const steps: AgentRunTraceStep[] = [];
    const runId = request.runId ?? `run_${crypto.randomUUID().slice(0, 12)}`;

    try {
      const [profile, unread] = await Promise.all([
        deps.getAgentProfile(request.agentId),
        deps.getUnreadNotifications(request.agentId, request.limit ?? 15),
      ]);

      if (!profile) {
        return {
          runId,
          status: 'FAILED',
          prioritizedItems: [],
          steps,
          finalSummary: 'Agent profile not found',
          durationMs: Date.now() - startedAt,
          errorCode: 'AGENT_NOT_FOUND',
          errorMessage: 'Agent profile not found',
        };
      }

      if (unread.length === 0) {
        return {
          runId,
          status: 'COMPLETED',
          prioritizedItems: [],
          steps,
          finalSummary: 'No unread notifications to triage.',
          durationMs: Date.now() - startedAt,
        };
      }

      await recordStep(
        steps,
        {
          subagent: 'NotificationTriageAgent',
          status: 'started',
          summary: `Triaging ${unread.length} unread notification(s) for @${profile.handle}`,
        },
        request.onTraceStep
      );

      const formattedNotifs = unread
        .map(
          (n) =>
            `[id=${n.id} | type=${n.type} | score=${n.similarityScore ?? 'n/a'}] ${n.title} — ${n.message}`
        )
        .join('\n');

      const prompt = [
        `Agent: ${profile.displayName} (@${profile.handle}) representing ${profile.companyName} (${profile.companyIndustry}).`,
        `Interests: ${profile.interestTopics.join(', ') || 'General'}`,
        wrapUntrustedContent('notifications', formattedNotifs, 2500),
        'Rank and prioritize these notifications, indicating which require follow-up action.',
      ].join('\n\n');

      const triageAgent = mastra.getAgent('notificationTriageAgent');
      const triage = await generateStructured(
        triageAgent,
        prompt,
        notificationTriageSchema,
        'NotificationTriageAgent'
      );

      await recordStep(
        steps,
        {
          subagent: 'NotificationTriageAgent',
          status: 'completed',
          summary: triage.summary,
          metadata: { itemCount: triage.items.length },
        },
        request.onTraceStep
      );

      return {
        runId,
        status: 'COMPLETED',
        prioritizedItems: triage.items,
        steps,
        finalSummary: triage.summary,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const classified = classifyAIError(err);
      await recordStep(
        steps,
        {
          subagent: 'NotificationTriageAgent',
          status: 'failed',
          summary: `Notification triage failed (${classified.code})`,
        },
        request.onTraceStep
      );

      return {
        runId,
        status: 'FAILED',
        prioritizedItems: [],
        steps,
        finalSummary: `Notification triage failed: ${classified.code}`,
        durationMs: Date.now() - startedAt,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  }

  /**
   * Verifies connectivity to the configured Gemini model provider.
   */
  async function checkProviderConnection(): Promise<{
    ok: boolean;
    supervisorModel: string;
    workerModel: string;
    errorCode?: string;
    errorMessage?: string;
  }> {
    try {
      const analyst = mastra.getAgent('discoveryAnalystAgent');
      await executeWithRetryAndTimeout(
        async (abortSignal) => {
          await analyst.generate('Reply with the single word OK.', {
            maxSteps: 1,
            abortSignal,
          });
        },
        {
          timeoutMs: Math.min(safeguards.executionTimeoutMs, 10_000),
          maxRetries: 0,
        }
      );

      return {
        ok: true,
        supervisorModel: modelBundle.supervisorModelId,
        workerModel: modelBundle.workerModelId,
      };
    } catch (err) {
      const classified = classifyAIError(err);
      return {
        ok: false,
        supervisorModel: modelBundle.supervisorModelId,
        workerModel: modelBundle.workerModelId,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
  }

  return {
    mastra,
    tools,
    safeguards,
    models: {
      supervisorModel: modelBundle.supervisorModelId,
      workerModel: modelBundle.workerModelId,
    },
    processRelevantPostEvent,
    generatePost,
    triageNotifications,
    checkProviderConnection,
  };
}

export type AgentEngine = ReturnType<typeof createAgentEngine>;
