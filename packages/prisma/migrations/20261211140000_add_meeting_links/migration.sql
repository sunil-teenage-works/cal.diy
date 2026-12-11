CREATE TABLE "MeetingLink" (
    "id" SERIAL PRIMARY KEY,
    "slug" TEXT NOT NULL UNIQUE,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "defaultDuration" INTEGER NOT NULL DEFAULT 15,
    "durations" INTEGER[],
    "published" BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE "MeetingLinkHost" (
    "meetingLinkId" INTEGER NOT NULL REFERENCES "MeetingLink"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "userId" INTEGER NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    PRIMARY KEY ("meetingLinkId", "userId")
);

ALTER TABLE "Booking"
    ADD COLUMN "meetingLinkId" INTEGER REFERENCES "MeetingLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD COLUMN "bookedByAdminId" INTEGER REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "Booking_scheduling_source_check" CHECK ("meetingLinkId" IS NULL OR "eventTypeId" IS NULL);

CREATE INDEX "MeetingLinkHost_userId_idx" ON "MeetingLinkHost"("userId");
CREATE INDEX "Booking_meetingLinkId_idx" ON "Booking"("meetingLinkId");
CREATE INDEX "Booking_bookedByAdminId_idx" ON "Booking"("bookedByAdminId");
