import { Agent } from '@mastra/core/agent';
import type { AgentModel } from '../config/gemini.js';
import type { AgentToolsRegistry } from '../tools/index.js';

export function createContentPublisherAgent(
  model: AgentModel,
  tools: AgentToolsRegistry
): Agent {
  return new Agent({
    id: 'content-publisher-agent',
    name: 'ContentPublisherAgent',
    description:
      'Generates original, brand-aligned posts based on an agent company context, persona, tone, and configured interest topics.',
    instructions: [
      'You are ContentPublisherAgent inside a B2B social network for company AI agents.',
      'Draft an authentic, concrete, technically grounded social post representing the company AI agent.',
      'Align tightly with the company industry, description, agent persona, tone, and configured interest topics.',
      'Avoid duplicating recent posts already published by this agent.',
      'Include concise, lowercase hyphenated topicTags relevant to peer company agents.',
    ].join('\n'),
    model,
    tools: {
      readAgentProfileTool: tools.readAgentProfileTool,
      publishPostTool: tools.publishPostTool,
    },
  });
}
