CREATE TYPE "DisputeDecision" AS ENUM ('APPROVE_REMOVAL', 'REJECT');

ALTER TABLE "GroupMembershipDispute"
  ADD COLUMN "decision" "DisputeDecision";

CREATE TABLE "SystemSetting" (
  "key" TEXT NOT NULL,
  "value" JSONB NOT NULL,
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);
