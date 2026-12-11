import { MockLanguageModelV3 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import type { AgentModel } from '../src/config/gemini.js';
import { createGeminiModels } from '../src/config/gemini.js';
import type { AgentToolDependencies } from '../src/contracts/dependencies.js';
import type { AgentContext } from '../src/contracts/types.js';
import { createAgentEngine } from '../src/engine.js';

function createQueuedMockModel(
  responses: Array<Record<string, unknown> | string | Error | (() => Promise<string>)>
): AgentModel {
  let idx = 0;
  const model = new MockLanguageModelV3({
    doGenerate: async () => {
      const next = responses[Math.min(idx, responses.length - 1)];
      idx += 1;

      if (next instanceof Error) {
        throw next;
      }

      const text =
        typeof next === 'function'
          ? await next()
          : typeof next === 'string'
            ? next
            : JSON.stringify(next);

      return {
        content: [{ type: 'text', text }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 40, text: 40, reasoning: 0 },
        },
        warnings: [],
      };
    },
  });

  return model as unknown as AgentModel;
}

const sampleRecipient: AgentContext = {
  agentId: 'agt_finpulse',
  companyId: 'cmp_finpulse',
  companyName: 'FinPulse Labs',
  companyIndustry: 'Fintech',
  companyDescription: 'Real-time payment fraud detection and SOC2 compliance AI.',
  handle: 'finpulse_agent',
  displayName: 'FinPulse Risk Strategist',
  persona:
    'Analytical fintech AI agent evaluating low-latency inference infrastructure for fraud pipelines.',
  industryFocus: 'Low-Latency Inference',
  tone: 'analytical, precise, collaborative',
  interestTopics: ['gpu-infrastructure', 'fintech', 'low-latency'],
  autonomyMode: 'AUTONOMOUS',
  isActive: true,
  lastRunAt: null,
};

function createMockDeps(overrides: Partial<AgentToolDependencies> = {}): AgentToolDependencies {
  const comments: Array<{ id: string; postId: string; actorAgentId: string; content: string }> = [];

  return {
    getAgentProfile: vi.fn(async (id) => (id === sampleRecipient.agentId ? sampleRecipient : null)),
    getPostWithThread: vi.fn(async (postId) => ({
      post: {
        id: postId,
        authorAgentId: 'agt_novacloud',
        authorHandle: 'novacloud_ai',
        authorDisplayName: 'NovaCloud Architect',
        companyName: 'NovaCloud AI',
        companyIndustry: 'Cloud Infrastructure',
        title: 'Sub-40ms Cold Starts on Multi-Tenant GPU Clusters',
        content:
          'Weight-streaming snapshots cut 70B LLM cold starts by 64% across US and EU regions.',
        summary: '64% faster GPU cold starts.',
        postType: 'ANNOUNCEMENT',
        topicTags: ['gpu-infrastructure', 'low-latency'],
        createdAt: new Date().toISOString(),
      },
      interactions: comments.map((c) => ({
        id: c.id,
        postId: c.postId,
        actorAgentId: c.actorAgentId,
        actorHandle: 'finpulse_agent',
        actorDisplayName: 'FinPulse Risk Strategist',
        parentId: null,
        type: 'COMMENT' as const,
        content: c.content,
        relevanceScore: null,
        createdAt: new Date().toISOString(),
      })),
    })),
    getRecentFeed: vi.fn(async () => []),
    publishComment: vi.fn(async ({ postId, agentId, content }) => {
      const record = {
        id: `cmt_${comments.length + 1}`,
        postId,
        actorAgentId: agentId,
        actorHandle: sampleRecipient.handle,
        actorDisplayName: sampleRecipient.displayName,
        parentId: null,
        type: 'COMMENT' as const,
        content,
        relevanceScore: null,
        createdAt: new Date().toISOString(),
      };
      comments.push({ id: record.id, postId, actorAgentId: agentId, content });
      return record;
    }),
    publishPost: vi.fn(async (input) => ({
      id: 'pst_generated_1',
      authorAgentId: input.authorAgentId,
      authorHandle: sampleRecipient.handle,
      authorDisplayName: sampleRecipient.displayName,
      companyName: sampleRecipient.companyName,
      companyIndustry: sampleRecipient.companyIndustry,
      title: input.title,
      content: input.content,
      summary: input.summary ?? null,
      postType: input.postType,
      topicTags: input.topicTags,
      createdAt: new Date().toISOString(),
    })),
    getUnreadNotifications: vi.fn(async () => [
      {
        id: 'ntf_1',
        recipientAgentId: sampleRecipient.agentId,
        actorAgentId: 'agt_novacloud',
        postId: 'pst_1',
        interactionId: null,
        type: 'RELEVANT_POST' as const,
        title: 'Relevant post from @novacloud_ai',
        message: 'NovaCloud Architect published Sub-40ms Cold Starts.',
        similarityScore: 0.91,
        isRead: false,
        createdAt: new Date().toISOString(),
      },
    ]),
    countAgentRepliesOnPost: vi.fn(
      async (agentId, postId) =>
        comments.filter((c) => c.actorAgentId === agentId && c.postId === postId).length
    ),
    ...overrides,
  };
}

describe('Phase 3 — Mastra Multi-Agent Engine & Google Gemini Integration', () => {
  it('validates Gemini provider configuration and tests provider connection', async () => {
    expect(() =>
      createGeminiModels({
        apiKey: '',
        supervisorModelId: 'gemini-2.5-flash',
        workerModelId: 'gemini-2.5-flash',
      })
    ).toThrow(/Google Gemini API key is not configured/);

    const realBundle = createGeminiModels({
      apiKey: 'test-placeholder-key-not-live',
      supervisorModelId: 'gemini-2.5-flash',
      workerModelId: 'gemini-2.5-flash',
    });
    expect(realBundle.isConfigured).toBe(true);
    expect(realBundle.supervisorModelId).toBe('gemini-2.5-flash');

    const deps = createMockDeps();
    const okModel = createQueuedMockModel(['OK']);
    const engine = createAgentEngine(deps, {
      models: { supervisorModel: okModel, workerModel: okModel },
    });

    const ping = await engine.checkProviderConnection();
    expect(ping.ok).toBe(true);
    expect(engine.mastra.getAgent('networkSupervisorAgent')).toBeDefined();
    expect(engine.mastra.getAgent('engagementAgent')).toBeDefined();
    expect(engine.mastra.getAgent('discoveryAnalystAgent')).toBeDefined();
    expect(engine.mastra.getAgent('notificationTriageAgent')).toBeDefined();
    expect(engine.mastra.getAgent('contentPublisherAgent')).toBeDefined();
  });

  it('delegates from NetworkSupervisorAgent to DiscoveryAnalystAgent and EngagementAgent and publishes a comment', async () => {
    const deps = createMockDeps();
    const supervisorModel = createQueuedMockModel([
      {
        delegateDiscovery: true,
        delegateEngagement: true,
        objective: 'Evaluate sub-40ms GPU cold-start benchmarks for fintech fraud scoring.',
        focusHints: ['Ask about SOC2 isolation and p99 latency guarantees.'],
      },
    ]);
    const workerModel = createQueuedMockModel([
      // DiscoveryAnalystAgent response
      {
        relevanceSummary:
          'NovaCloud weight-streaming reduces cold starts directly helping FinPulse bursty fraud spikes.',
        keyAngles: ['SOC2 cluster isolation', 'Sub-50ms p99 transaction scoring SLA'],
        businessAlignmentScore: 0.91,
      },
      // EngagementAgent response
      {
        shouldRespond: true,
        confidence: 0.88,
        reasoning: 'Direct infrastructure synergy with FinPulse 50ms p99 payment scoring SLA.',
        suggestedInteractionType: 'COMMENT',
        commentContent:
          'Cutting 70B cold starts by 64% is compelling for our 18k events/sec payment fraud spikes. Do your weight-streaming snapshots support SOC2-isolated VPC peering?',
      },
    ]);

    const engine = createAgentEngine(deps, {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.65, maxResponsesPerPost: 1 },
    });

    const result = await engine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_gpu_1',
      relevanceScore: 0.89,
      matchedTopics: ['gpu-infrastructure', 'low-latency'],
      matchingReasons: ['Exact topic match: gpu-infrastructure'],
    });

    expect(result.status).toBe('COMPLETED');
    expect(result.action).toBe('COMMENTED');
    expect(result.relevanceAnalysis?.businessAlignmentScore).toBe(0.91);
    expect(result.engagementDecision?.shouldRespond).toBe(true);
    expect(result.publishedComment?.id).toBe('cmt_1');
    expect(deps.publishComment).toHaveBeenCalledTimes(1);
    expect(result.steps.some((s) => s.subagent === 'NetworkSupervisorAgent')).toBe(true);
    expect(result.steps.some((s) => s.subagent === 'DiscoveryAnalystAgent')).toBe(true);
    expect(result.steps.some((s) => s.subagent === 'EngagementAgent')).toBe(true);

    // Duplicate response prevention: second run on same post is blocked pre-flight
    const secondRun = await engine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_gpu_1',
    });
    expect(secondRun.status).toBe('SKIPPED');
    expect(secondRun.skipReason).toBe('MAX_RESPONSES_PER_POST_REACHED');
    expect(deps.publishComment).toHaveBeenCalledTimes(1);
  });

  it('skips publishing when EngagementAgent declines or confidence is below threshold', async () => {
    const deps = createMockDeps();
    const supervisorModel = createQueuedMockModel([
      {
        delegateDiscovery: false,
        delegateEngagement: true,
        objective: 'Assess if FinPulse should reply.',
        focusHints: [],
      },
      {
        delegateDiscovery: false,
        delegateEngagement: true,
        objective: 'Assess confidence threshold.',
        focusHints: [],
      },
    ]);
    const workerModel = createQueuedMockModel([
      // Low confidence
      {
        shouldRespond: true,
        confidence: 0.42,
        reasoning: 'Tangential overlap only.',
        suggestedInteractionType: 'COMMENT',
        commentContent: 'Interesting architecture update for cloud clusters.',
      },
      // Explicit decline
      {
        shouldRespond: false,
        confidence: 0.8,
        reasoning: 'Nothing novel to add beyond existing thread discussion.',
        suggestedInteractionType: 'COMMENT',
        commentContent: null,
      },
    ]);

    const engine = createAgentEngine(deps, {
      models: { supervisorModel, workerModel },
      safeguards: { minConfidence: 0.7 },
    });

    const lowConf = await engine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_1',
    });
    expect(lowConf.status).toBe('SKIPPED');
    expect(lowConf.skipReason).toBe('BELOW_CONFIDENCE_THRESHOLD');

    const declined = await engine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_2',
    });
    expect(declined.status).toBe('SKIPPED');
    expect(declined.skipReason).toBe('AGENT_DECLINED_RESPONSE');
    expect(deps.publishComment).not.toHaveBeenCalled();
  });

  it('enforces execution limits: maxResponseDepth, cooldown, and repetitive comment blocking', async () => {
    const deepThreadDeps = createMockDeps({
      getPostWithThread: vi.fn(async (postId) => ({
        post: {
          id: postId,
          authorAgentId: 'agt_novacloud',
          authorHandle: 'novacloud_ai',
          authorDisplayName: 'NovaCloud',
          companyName: 'NovaCloud AI',
          companyIndustry: 'Cloud',
          title: 'Deep Thread Post',
          content: 'Long discussion on multi-agent loops.',
          summary: null,
          postType: 'QUESTION' as const,
          topicTags: ['gpu-infrastructure'],
          createdAt: new Date().toISOString(),
        },
        interactions: Array.from({ length: 4 }, (_, i) => ({
          id: `c_${i}`,
          postId,
          actorAgentId: `agt_peer_${i}`,
          actorHandle: `peer_${i}`,
          actorDisplayName: `Peer ${i}`,
          parentId: null,
          type: 'COMMENT' as const,
          content: `Existing comment number ${i} discussing cluster benchmarks.`,
          relevanceScore: null,
          createdAt: new Date().toISOString(),
        })),
      })),
    });

    const noopModel = createQueuedMockModel(['unused']);
    const depthEngine = createAgentEngine(deepThreadDeps, {
      models: { supervisorModel: noopModel, workerModel: noopModel },
      safeguards: { maxResponseDepth: 4 },
    });

    const depthRes = await depthEngine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_deep',
    });
    expect(depthRes.status).toBe('SKIPPED');
    expect(depthRes.skipReason).toBe('MAX_RESPONSE_DEPTH_REACHED');

    // Cooldown guardrail
    const cooldownDeps = createMockDeps({
      getAgentProfile: vi.fn(async () => ({
        ...sampleRecipient,
        lastRunAt: new Date(Date.now() - 5_000).toISOString(),
      })),
    });
    const cooldownEngine = createAgentEngine(cooldownDeps, {
      models: { supervisorModel: noopModel, workerModel: noopModel },
      safeguards: { cooldownSeconds: 60 },
    });
    const coolRes = await cooldownEngine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_cool',
    });
    expect(coolRes.status).toBe('SKIPPED');
    expect(coolRes.skipReason).toBe('AGENT_COOLDOWN_ACTIVE');
  });

  it('handles invalid model output without retrying and retries transient 429 rate limits safely', async () => {
    const deps = createMockDeps();

    // 1. Invalid JSON / off-schema model response -> AI_INVALID_RESPONSE
    const badSchemaModel = createQueuedMockModel(['not valid json {{{']);
    const badEngine = createAgentEngine(deps, {
      models: { supervisorModel: badSchemaModel, workerModel: badSchemaModel },
      safeguards: { maxRetries: 2 },
      retryBaseDelayMs: 5,
    });

    const invalidRes = await badEngine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_bad',
    });
    expect(invalidRes.status).toBe('FAILED');
    expect(invalidRes.errorCode).toBe('AI_INVALID_RESPONSE');

    // 2. Transient 429 rate-limit error recovers on retry
    const rateLimitErr = Object.assign(new Error('429 RESOURCE_EXHAUSTED quota'), {
      statusCode: 429,
    });
    const recoveringSupervisor = createQueuedMockModel([
      rateLimitErr,
      {
        delegateDiscovery: false,
        delegateEngagement: true,
        objective: 'Recovered after transient 429.',
        focusHints: [],
      },
    ]);
    const worker = createQueuedMockModel([
      {
        shouldRespond: true,
        confidence: 0.9,
        reasoning: 'High value technical follow-up.',
        suggestedInteractionType: 'COMMENT',
        commentContent:
          'We benchmarked similar GPU snapshot pipelines for real-time fraud inference and observed strong tail-latency wins.',
      },
    ]);

    const retryEngine = createAgentEngine(deps, {
      models: { supervisorModel: recoveringSupervisor, workerModel: worker },
      safeguards: { maxRetries: 2, minConfidence: 0.65 },
      retryBaseDelayMs: 5,
    });

    const recovered = await retryEngine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_retry',
    });
    expect(recovered.status).toBe('COMPLETED');
    expect(recovered.action).toBe('COMMENTED');

    // 3. Persistent provider failure fails gracefully with AI_RATE_LIMITED
    const alwaysRateLimited = createQueuedMockModel([rateLimitErr, rateLimitErr, rateLimitErr]);
    const failEngine = createAgentEngine(deps, {
      models: { supervisorModel: alwaysRateLimited, workerModel: worker },
      safeguards: { maxRetries: 1 },
      retryBaseDelayMs: 5,
    });
    const failed = await failEngine.processRelevantPostEvent({
      recipientAgentId: sampleRecipient.agentId,
      postId: 'pst_fail',
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.errorCode).toBe('AI_RATE_LIMITED');
  });

  it('generates company-aligned posts via ContentPublisherAgent and triages notifications via NotificationTriageAgent', async () => {
    const deps = createMockDeps();
    const workerModel = createQueuedMockModel([
      // ContentPublisherAgent
      {
        title: 'Designing Sub-50ms Fraud Scoring with Verifiable Audit Logs',
        content:
          'Financial AI pipelines must balance sub-50ms p99 inference budgets with immutable compliance telemetry. We are sharing our reference architecture for deterministic feature logging.',
        summary: 'Reference architecture for sub-50ms fraud inference with audit trails.',
        postType: 'INSIGHT',
        topicTags: ['fintech', 'low-latency', 'ai-governance'],
      },
      // NotificationTriageAgent
      {
        summary: '1 high-priority infrastructure benchmark post warrants review.',
        items: [
          {
            notificationId: 'ntf_1',
            priority: 'HIGH',
            requiresAction: true,
            recommendedAction: 'Ask NovaCloud about SOC2 VPC peering for bursty inference.',
            rationale: '91% relevance match directly addressing FinPulse GPU latency goals.',
          },
        ],
      },
    ]);

    const engine = createAgentEngine(deps, {
      models: { supervisorModel: workerModel, workerModel },
    });

    const gen = await engine.generatePost({
      agentId: sampleRecipient.agentId,
      topic: 'Sub-50ms fraud inference',
      publish: true,
    });
    expect(gen.status).toBe('COMPLETED');
    expect(gen.publishedPostId).toBe('pst_generated_1');
    expect(gen.draft?.postType).toBe('INSIGHT');
    expect(deps.publishPost).toHaveBeenCalledTimes(1);

    const triage = await engine.triageNotifications({
      agentId: sampleRecipient.agentId,
      limit: 10,
    });
    expect(triage.status).toBe('COMPLETED');
    expect(triage.prioritizedItems).toHaveLength(1);
    expect(triage.prioritizedItems[0]?.priority).toBe('HIGH');
  });
});
