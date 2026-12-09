CREATE TYPE "public"."MeetingMinutesStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENDING_EMAIL', 'COMPLETED', 'FAILED', 'SKIPPED');
CREATE TYPE "public"."MeetingMinutesNotificationStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED');

CREATE TABLE "public"."MeetingMinutesActivation" (
    "id" INTEGER NOT NULL,
    "activatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MeetingMinutesActivation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "public"."MeetingMinutesJob" (
    "bookingId" INTEGER NOT NULL,
    "status" "public"."MeetingMinutesStatus" NOT NULL DEFAULT 'PENDING',
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "generationFailures" INTEGER NOT NULL DEFAULT 0,
    "deliveryAttempts" INTEGER NOT NULL DEFAULT 0,
    "deliveryErrors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "transcriptRefs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "draft" JSONB,
    "emailSubject" TEXT,
    "lastError" TEXT,
    "notificationStatus" "public"."MeetingMinutesNotificationStatus",
    "notificationError" TEXT,
    "processedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MeetingMinutesJob_pkey" PRIMARY KEY ("bookingId"),
    CONSTRAINT "MeetingMinutesJob_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "public"."Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "Booking_status_endTime_idx" ON "public"."Booking"("status", "endTime");
CREATE INDEX "MeetingMinutesJob_status_nextAttemptAt_idx" ON "public"."MeetingMinutesJob"("status", "nextAttemptAt");
CREATE INDEX "MeetingMinutesJob_status_leaseExpiresAt_idx" ON "public"."MeetingMinutesJob"("status", "leaseExpiresAt");
CREATE INDEX "MeetingMinutesJob_notificationStatus_leaseExpiresAt_idx" ON "public"."MeetingMinutesJob"("notificationStatus", "leaseExpiresAt");
