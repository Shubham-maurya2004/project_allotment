CREATE TYPE "VerificationRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "MeetingStatus" AS ENUM ('SCHEDULED', 'CANCELLED', 'COMPLETED');

ALTER TABLE "Meeting"
  ADD COLUMN "status" "MeetingStatus" NOT NULL DEFAULT 'SCHEDULED',
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

CREATE TABLE "StudentVerificationRequest" (
  "id" TEXT NOT NULL,
  "googleSub" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "rollNumber" TEXT NOT NULL,
  "status" "VerificationRequestStatus" NOT NULL DEFAULT 'PENDING',
  "matchedStudentId" TEXT,
  "resolution" TEXT,
  "reviewedBy" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StudentVerificationRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StudentVerificationRequest_googleSub_key"
  ON "StudentVerificationRequest"("googleSub");
CREATE INDEX "StudentVerificationRequest_status_createdAt_idx"
  ON "StudentVerificationRequest"("status", "createdAt");

ALTER TABLE "GuidePreference"
  ADD CONSTRAINT "GuidePreference_facultyId_fkey"
  FOREIGN KEY ("facultyId") REFERENCES "Faculty"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
