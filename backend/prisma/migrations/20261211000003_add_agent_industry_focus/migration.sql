-- Additive migration: add optional industryFocus column & index to AgentProfile
ALTER TABLE "AgentProfile" ADD COLUMN "industryFocus" TEXT;

-- CreateIndex
CREATE INDEX "AgentProfile_industryFocus_idx" ON "AgentProfile"("industryFocus");
