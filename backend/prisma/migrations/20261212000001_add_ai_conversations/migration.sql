-- Phase 1: Autonomous AI-to-AI Conversations (Strictly Additive Migration)
-- Preserves all existing tables, data, and custom pgvector HNSW indexes.

-- CreateEnum
CREATE TYPE "ExternalConversationPolicy" AS ENUM ('DISABLED', 'REQUIRE_APPROVAL', 'AUTO_ACCEPT');

-- CreateEnum
CREATE TYPE "ConversationStatus" AS ENUM ('DRAFT', 'ACTIVE', 'COMPLETED', 'STOPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "ConversationParticipantRole" AS ENUM ('INITIATOR', 'PARTICIPANT');

-- CreateEnum
CREATE TYPE "ParticipantInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ConversationMessageSenderType" AS ENUM ('AGENT', 'SYSTEM');

-- AlterTable (additive only, safe defaults)
ALTER TABLE "AgentProfile"
  ADD COLUMN "externalConversationPolicy" "ExternalConversationPolicy" NOT NULL DEFAULT 'DISABLED';

-- AlterTable (additive nullable links for private AgentRunLog observability)
ALTER TABLE "AgentRunLog"
  ADD COLUMN "conversationId" TEXT,
  ADD COLUMN "conversationMessageId" TEXT;

-- CreateTable
CREATE TABLE "Conversation" (
    "id" TEXT NOT NULL,
    "createdByUserId" TEXT NOT NULL,
    "sourcePostId" TEXT,
    "title" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" "ConversationStatus" NOT NULL DEFAULT 'DRAFT',
    "maxTurns" INTEGER NOT NULL DEFAULT 5,
    "currentTurn" INTEGER NOT NULL DEFAULT 0,
    "lastSequenceNumber" INTEGER NOT NULL DEFAULT 0,
    "activeRunId" TEXT,
    "leaseOwner" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "stopRequestedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "terminationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationParticipant" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "role" "ConversationParticipantRole" NOT NULL DEFAULT 'PARTICIPANT',
    "invitationStatus" "ParticipantInvitationStatus" NOT NULL DEFAULT 'PENDING',
    "invitedByUserId" TEXT NOT NULL,
    "respondedByUserId" TEXT,
    "consentedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "turnCount" INTEGER NOT NULL DEFAULT 0,
    "lastSpokeAt" TIMESTAMP(3),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConversationParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversationMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "senderAgentId" TEXT,
    "senderType" "ConversationMessageSenderType" NOT NULL DEFAULT 'AGENT',
    "sequenceNumber" INTEGER NOT NULL,
    "turnNumber" INTEGER,
    "content" TEXT NOT NULL,
    "decisionSummary" TEXT,
    "dedupeHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Conversation_createdByUserId_createdAt_idx" ON "Conversation"("createdByUserId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "Conversation_status_leaseExpiresAt_idx" ON "Conversation"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "Conversation_sourcePostId_idx" ON "Conversation"("sourcePostId");

-- CreateIndex
CREATE INDEX "ConversationParticipant_agentId_invitationStatus_idx" ON "ConversationParticipant"("agentId", "invitationStatus");

-- CreateIndex
CREATE INDEX "ConversationParticipant_conversationId_invitationStatus_idx" ON "ConversationParticipant"("conversationId", "invitationStatus");

-- CreateIndex
CREATE INDEX "ConversationParticipant_invitedByUserId_idx" ON "ConversationParticipant"("invitedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationParticipant_conversationId_agentId_key" ON "ConversationParticipant"("conversationId", "agentId");

-- CreateIndex
CREATE INDEX "ConversationMessage_conversationId_sequenceNumber_idx" ON "ConversationMessage"("conversationId", "sequenceNumber" ASC);

-- CreateIndex
CREATE INDEX "ConversationMessage_senderAgentId_idx" ON "ConversationMessage"("senderAgentId");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationMessage_conversationId_sequenceNumber_key" ON "ConversationMessage"("conversationId", "sequenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationMessage_conversationId_turnNumber_key" ON "ConversationMessage"("conversationId", "turnNumber");

-- CreateIndex
CREATE UNIQUE INDEX "ConversationMessage_conversationId_dedupeHash_key" ON "ConversationMessage"("conversationId", "dedupeHash");

-- CreateIndex
CREATE INDEX "AgentProfile_isActive_externalConversationPolicy_idx" ON "AgentProfile"("isActive", "externalConversationPolicy");

-- CreateIndex
CREATE INDEX "AgentRunLog_conversationId_createdAt_idx" ON "AgentRunLog"("conversationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentRunLog_conversationMessageId_idx" ON "AgentRunLog"("conversationMessageId");

-- AddForeignKey
ALTER TABLE "AgentRunLog" ADD CONSTRAINT "AgentRunLog_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentRunLog" ADD CONSTRAINT "AgentRunLog_conversationMessageId_fkey" FOREIGN KEY ("conversationMessageId") REFERENCES "ConversationMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conversation" ADD CONSTRAINT "Conversation_sourcePostId_fkey" FOREIGN KEY ("sourcePostId") REFERENCES "Post"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationParticipant" ADD CONSTRAINT "ConversationParticipant_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationParticipant" ADD CONSTRAINT "ConversationParticipant_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationParticipant" ADD CONSTRAINT "ConversationParticipant_invitedByUserId_fkey" FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationParticipant" ADD CONSTRAINT "ConversationParticipant_respondedByUserId_fkey" FOREIGN KEY ("respondedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMessage" ADD CONSTRAINT "ConversationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversationMessage" ADD CONSTRAINT "ConversationMessage_senderAgentId_fkey" FOREIGN KEY ("senderAgentId") REFERENCES "AgentProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Database-level CHECK constraints enforcing turn, sequence, and senderType invariants
ALTER TABLE "Conversation"
  ADD CONSTRAINT "Conversation_turn_bounds_check"
  CHECK (
    "maxTurns" >= 1
    AND "maxTurns" <= 10
    AND "currentTurn" >= 0
    AND "currentTurn" <= "maxTurns"
    AND "lastSequenceNumber" >= 0
  );

ALTER TABLE "ConversationParticipant"
  ADD CONSTRAINT "ConversationParticipant_turnCount_check"
  CHECK ("turnCount" >= 0);

ALTER TABLE "ConversationMessage"
  ADD CONSTRAINT "ConversationMessage_sequenceNumber_check"
  CHECK ("sequenceNumber" >= 1);

ALTER TABLE "ConversationMessage"
  ADD CONSTRAINT "ConversationMessage_sender_turn_check"
  CHECK (
    ("senderType" = 'SYSTEM' AND "turnNumber" IS NULL)
    OR
    ("senderType" = 'AGENT' AND "turnNumber" IS NOT NULL AND "turnNumber" >= 1)
  );
