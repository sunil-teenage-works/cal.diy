ALTER TABLE "MeetingLink" ADD COLUMN "createdById" INTEGER;

CREATE INDEX "MeetingLink_createdById_idx" ON "MeetingLink"("createdById");

ALTER TABLE "MeetingLink" ADD CONSTRAINT "MeetingLink_createdById_fkey"
    FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Existing links did not record an author. Use the sole instance admin when they are already a host.
UPDATE "MeetingLink" AS link
SET "createdById" = admin.id
FROM (SELECT min(id) AS id FROM "users" WHERE role = 'ADMIN' HAVING count(*) = 1) AS admin
WHERE EXISTS (
    SELECT 1 FROM "MeetingLinkHost" AS host
    WHERE host."meetingLinkId" = link.id AND host."userId" = admin.id
);
