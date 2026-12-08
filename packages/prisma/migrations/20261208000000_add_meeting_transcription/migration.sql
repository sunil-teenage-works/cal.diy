-- CreateEnum
CREATE TYPE "public"."MeetingTranscriptionStatus" AS ENUM ('PENDING', 'RUNNING', 'FINALIZING', 'READY', 'PARTIAL', 'FAILED');

-- CreateTable
CREATE TABLE "public"."MeetingTranscription" (
    "id" TEXT NOT NULL,
    "bookingUid" TEXT NOT NULL,
    "dailyMeetingId" TEXT NOT NULL,
    "roomName" TEXT NOT NULL,
    "roomUrl" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" "public"."MeetingTranscriptionStatus" NOT NULL DEFAULT 'PENDING',
    "captureVersion" INTEGER NOT NULL DEFAULT 1,
    "stopRequested" BOOLEAN NOT NULL DEFAULT false,
    "partial" BOOLEAN NOT NULL DEFAULT false,
    "workerSessionId" TEXT,
    "leaseId" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "objectName" TEXT,

    CONSTRAINT "MeetingTranscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."TranscriptionParticipant" (
    "id" TEXT NOT NULL,
    "transcriptionId" TEXT NOT NULL,
    "identity" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,

    CONSTRAINT "TranscriptionParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."TranscriptionStream" (
    "id" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "dailyParticipantId" TEXT NOT NULL,
    "offsetMs" INTEGER NOT NULL,

    CONSTRAINT "TranscriptionStream_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."TranscriptionSegment" (
    "id" SERIAL NOT NULL,
    "streamId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "startMs" INTEGER NOT NULL,
    "endMs" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "language" TEXT,
    "gap" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "TranscriptionSegment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MeetingTranscription_dailyMeetingId_key" ON "public"."MeetingTranscription"("dailyMeetingId");

-- CreateIndex
CREATE INDEX "MeetingTranscription_bookingUid_startedAt_idx" ON "public"."MeetingTranscription"("bookingUid", "startedAt");

-- CreateIndex
CREATE INDEX "MeetingTranscription_status_leaseExpiresAt_idx" ON "public"."MeetingTranscription"("status", "leaseExpiresAt");

-- CreateIndex
CREATE INDEX "MeetingTranscription_expiresAt_idx" ON "public"."MeetingTranscription"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptionParticipant_transcriptionId_identity_key" ON "public"."TranscriptionParticipant"("transcriptionId", "identity");

-- CreateIndex
CREATE INDEX "TranscriptionStream_participantId_idx" ON "public"."TranscriptionStream"("participantId");

-- CreateIndex
CREATE UNIQUE INDEX "TranscriptionSegment_streamId_sequence_key" ON "public"."TranscriptionSegment"("streamId", "sequence");

-- AddForeignKey
ALTER TABLE "public"."TranscriptionParticipant" ADD CONSTRAINT "TranscriptionParticipant_transcriptionId_fkey" FOREIGN KEY ("transcriptionId") REFERENCES "public"."MeetingTranscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."TranscriptionStream" ADD CONSTRAINT "TranscriptionStream_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "public"."TranscriptionParticipant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."TranscriptionSegment" ADD CONSTRAINT "TranscriptionSegment_streamId_fkey" FOREIGN KEY ("streamId") REFERENCES "public"."TranscriptionStream"("id") ON DELETE CASCADE ON UPDATE CASCADE;
