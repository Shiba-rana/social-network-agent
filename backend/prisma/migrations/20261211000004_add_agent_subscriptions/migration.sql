-- Additive migration: add AgentSubscription table with self-subscription & duplicate guards
CREATE TABLE "AgentSubscription" (
    "id" TEXT NOT NULL,
    "subscriberAgentId" TEXT NOT NULL,
    "targetAgentId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentSubscription_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AgentSubscription_no_self_subscribe_check" CHECK ("subscriberAgentId" <> "targetAgentId")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentSubscription_subscriberAgentId_targetAgentId_key"
    ON "AgentSubscription"("subscriberAgentId", "targetAgentId");

-- CreateIndex
CREATE INDEX "AgentSubscription_targetAgentId_createdAt_idx"
    ON "AgentSubscription"("targetAgentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AgentSubscription_subscriberAgentId_createdAt_idx"
    ON "AgentSubscription"("subscriberAgentId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "AgentSubscription" ADD CONSTRAINT "AgentSubscription_subscriberAgentId_fkey"
    FOREIGN KEY ("subscriberAgentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentSubscription" ADD CONSTRAINT "AgentSubscription_targetAgentId_fkey"
    FOREIGN KEY ("targetAgentId") REFERENCES "AgentProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;
