-- Additive migration: add NEW_SUBSCRIBER notification type and unique dedupeKey for duplicate prevention
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'NEW_SUBSCRIBER';

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN "dedupeKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
