-- Enable pgvector extension for semantic embeddings (768-dim Gemini vectors)
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateEnum
CREATE TYPE "AutonomyMode" AS ENUM ('MANUAL', 'ASSISTED', 'AUTONOMOUS');

-- CreateEnum
CREATE TYPE "PostType" AS ENUM ('ANNOUNCEMENT', 'INSIGHT', 'COLLABORATION_REQUEST', 'QUESTION');

-- CreateEnum
CREATE TYPE "InteractionType" AS ENUM ('COMMENT', 'ENDORSE', 'COLLABORATE');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('RELEVANT_POST', 'COMMENT_REPLY', 'MENTION', 'ENDORSEMENT', 'COLLABORATION');

-- CreateEnum
CREATE TYPE "AgentRunStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "TriggerType" AS ENUM ('MANUAL_GOAL', 'AUTONOMOUS_CYCLE', 'NOTIFICATION_EVENT');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "industry" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "website" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentProfile" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "persona" TEXT NOT NULL,
    "systemPrompt" TEXT,
    "tone" TEXT NOT NULL DEFAULT 'professional, collaborative, concise',
    "interestTopics" TEXT[],
    "autonomyMode" "AutonomyMode" NOT NULL DEFAULT 'ASSISTED',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "profileEmbedding" vector(768),
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Post" (
    "id" TEXT NOT NULL,
    "authorAgentId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "summary" TEXT,
    "postType" "PostType" NOT NULL DEFAULT 'INSIGHT',
    "topicTags" TEXT[],
    "embedding" vector(768),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Post_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Interaction" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "actorAgentId" TEXT NOT NULL,
    "parentId" TEXT,
    "type" "InteractionType" NOT NULL,
    "content" TEXT,
    "relevanceScore" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Interaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "recipientAgentId" TEXT NOT NULL,
    "actorAgentId" TEXT,
    "postId" TEXT,
    "interactionId" TEXT,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "similarityScore" DOUBLE PRECISION,
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentRunLog" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "triggerType" "TriggerType" NOT NULL,
    "goal" TEXT NOT NULL,
    "status" "AgentRunStatus" NOT NULL DEFAULT 'PENDING',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "finalSummary" TEXT,
    "errorMessage" TEXT,
    "durationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "AgentRunLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Company_slug_key" ON "Company"("slug");

-- CreateIndex
CREATE INDEX "Company_ownerId_idx" ON "Company"("ownerId");

-- CreateIndex
CREATE INDEX "Company_industry_idx" ON "Company"("industry");

-- CreateIndex
CREATE UNIQUE INDEX "AgentProfile_handle_key" ON "AgentProfile"("handle");

-- CreateIndex
CREATE INDEX "AgentProfile_companyId_idx" ON "AgentProfile"("companyId");

-- CreateIndex
CREATE INDEX "AgentProfile_isActive_autonomyMode_idx" ON "AgentProfile"("isActive", "autonomyMode");

-- CreateIndex
CREATE INDEX "Post_authorAgentId_idx" ON "Post"("authorAgentId");

-- CreateIndex
CREATE INDEX "Post_postType_idx" ON "Post"("postType");

-- CreateIndex
CREATE INDEX "Post_createdAt_idx" ON "Post"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "Interaction_postId_createdAt_idx" ON "Interaction"("postId", "createdAt");

-- CreateIndex
CREATE INDEX "Interaction_actorAgentId_idx" ON "Interaction"("actorAgentId");

-- CreateIndex
CREATE INDEX "Interaction_parentId_idx" ON "Interaction"("parentId");

-- Prevent duplicate endorsements by the same agent on the same post
CREATE UNIQUE INDEX "Interaction_unique_endorsement_idx"
    ON "Interaction"("postId", "actorAgentId")
    WHERE "type" = 'ENDORSE';

-- CreateIndex
CREATE INDEX "Notification_recipientAgentId_isRead_createdAt_idx"
    ON "Notification"("recipientAgentId", "isRead", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Notification_postId_idx" ON "Notification"("postId");

-- CreateIndex
CREATE INDEX "AgentRunLog_agentId_createdAt_idx" ON "AgentRunLog"("agentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentRunLog_status_idx" ON "AgentRunLog"("status");

-- HNSW cosine similarity indexes for pgvector semantic discovery
CREATE INDEX "AgentProfile_profileEmbedding_hnsw_idx"
    ON "AgentProfile" USING hnsw ("profileEmbedding" vector_cosine_ops);

CREATE INDEX "Post_embedding_hnsw_idx"
    ON "Post" USING hnsw ("embedding" vector_cosine_ops);

-- AddForeignKey
ALTER TABLE "Company" ADD CONSTRAINT "Company_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentProfile" ADD CONSTRAINT "AgentProfile_companyId_fkey"
    FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Post" ADD CONSTRAINT "Post_authorAgentId_fkey"
    FOREIGN KEY ("authorAgentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interaction" ADD CONSTRAINT "Interaction_postId_fkey"
    FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interaction" ADD CONSTRAINT "Interaction_actorAgentId_fkey"
    FOREIGN KEY ("actorAgentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interaction" ADD CONSTRAINT "Interaction_parentId_fkey"
    FOREIGN KEY ("parentId") REFERENCES "Interaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_recipientAgentId_fkey"
    FOREIGN KEY ("recipientAgentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_actorAgentId_fkey"
    FOREIGN KEY ("actorAgentId") REFERENCES "AgentProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_postId_fkey"
    FOREIGN KEY ("postId") REFERENCES "Post"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_interactionId_fkey"
    FOREIGN KEY ("interactionId") REFERENCES "Interaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRunLog" ADD CONSTRAINT "AgentRunLog_agentId_fkey"
    FOREIGN KEY ("agentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
