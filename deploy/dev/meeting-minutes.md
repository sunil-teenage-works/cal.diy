# AI meeting minutes on self-hosted Cal.diy

The worker polls Cal.diy's booking lifecycle every minute. Cal.diy's Past view
uses the scheduled end time. Accepted bookings retain their `ACCEPTED` status
after that boundary. The worker discovers accepted Jitsi bookings
whose end time has passed, excludes cancelled and superseded bookings, and
inserts one PostgreSQL job per booking. The first enabled poll records the
activation time in PostgreSQL. Subsequent polls discover meetings ending from
that point onward, including meetings that end during worker downtime.
A replacement booking can qualify at its own scheduled end.
Transcription controls and Jitsi participant events
continue to operate independently. The worker waits for in-progress captures
to finalize, up to 125 minutes past the scheduled end time.

The app reads the booking-linked Soniox text from the existing private bucket
and uses the stored Jitsi speaker names as identity hints. The latest export of
a restarted capture includes earlier segments. Gemini receives the transcript
and booking context without the recipient addresses. The app validates the
structured English response, checks attribution and deadline evidence, and
renders one HTML and plain-text email. The organizer and booking attendees are
in TO. The four configured addresses are in CC. An address appearing in both
headers receives a single SMTP delivery. Email contains only the minutes.

## Configure the web application

Set these in the runtime environment for the web process. On GCP dev, the file
is root-readable `/etc/caldiy-dev/web.env`. Leave the booking application's
`EMAIL_SERVER_*` variables in place for other email flows.

```dotenv
MEETING_MINUTES_ENABLED=true
MEETING_MINUTES_CC=organizer1@company.example,organizer2@company.example,organizer3@company.example,organizer4@company.example
GEMINI_API_KEY=
GEMINI_MODEL=
SMTP_HOST=mail.smtp2go.com
SMTP_PORT=587
SMTP_USERNAME=
SMTP_PASSWORD=
SMTP_FROM_EMAIL=
SMTP_FROM_NAME=Cal.diy Meeting Assistant
```

- Provide four distinct organizer addresses. To test with one address on the
  isolated dev instance, set `MEETING_MINUTES_DEV_ALLOW_SINGLE_CC=true` and
  supply that address in `MEETING_MINUTES_CC`.
- Use a Gemini Developer API key from Google AI Studio with access to the
  configured model. Choose a model available to that key that supports
  `generateContent` and structured output. The worker authenticates using the
  `x-goog-api-key` header. Confirm your Gemini project's data terms and billing
  before processing confidential transcripts.
- Create an SMTP user and verify the sender address or domain in SMTP2GO.
  The worker requires STARTTLS on port 587 and uses implicit TLS on port 465.
  For successful jobs, `COMPLETED` means SMTP2GO accepted the message and all
  recipients. Consult SMTP2GO's activity for subsequent downstream bounces.
- Keep the existing `CRON_SECRET` and `TRANSCRIPTION_BUCKET` settings and the
  web application's existing Google Cloud Storage credentials. The agent never
  creates a bucket or alters the 90-day retention policy.

[Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output)
and [SMTP2GO SMTP settings](https://support.smtp2go.com/hc/en-gb/articles/223087627-SMTP-Settings).

## Deploy and schedule

1. Deploy a release containing these changes. On GCP dev, use the release SHA
   published by the development image workflow. The deployer runs the additive
   Prisma migration before starting the release.

   ```sh
   sudo /opt/caldiy-dev/deploy.sh pandora-gpu RELEASE_SHA
   ```

   For a manual installation, generate Prisma in the build and apply migrations
   with the target environment's database URL.

   ```sh
   yarn workspace @calcom/prisma generate-schemas
   yarn workspace @calcom/prisma db-deploy
   ```

2. Set the runtime variables before deployment. On GCP dev, rerun the deployer
   with the explicit release SHA after changing `/etc/caldiy-dev/web.env` so
   Compose recreates the web container with the new settings.
3. Install the timer and service on the GCP dev VM.

   ```sh
   sudo install -m 0644 deploy/dev/caldiy-dev-meeting-minutes.service /etc/systemd/system/
   sudo install -m 0644 deploy/dev/caldiy-dev-meeting-minutes.timer /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now caldiy-dev-meeting-minutes.timer
   sudo systemctl start caldiy-dev-meeting-minutes.service
   ```

   On another self-hosted installation, configure an existing scheduler to send
   `POST /api/cron/meeting-minutes` once per minute on the internal web origin.
   Use `Authorization: Bearer <CRON_SECRET>` and a timeout of at least 235
   seconds. Do not put the secret in URLs or scheduler logs. A successful poll
   returns HTTP 204. An authenticated poll with minutes disabled also returns 204.

## Inspect delivery and recover failures

```sql
SELECT "bookingId", status, "generationFailures", "deliveryAttempts",
       "deliveryErrors", "lastError", "nextAttemptAt", "sentAt",
       "notificationStatus", "notificationError"
FROM "MeetingMinutesJob"
ORDER BY "createdAt" DESC
LIMIT 25;
```

- `PENDING` jobs may be waiting for transcript finalization or a retry.
  Preparation and delivery have independent retry limits. A confirmed SMTP
  rejection retries after 2 and then 10 minutes, up to three total attempts.
  The worker reuses a validated draft across SMTP retries and discards it on
  completion or final failure.
- The job's booking primary key, atomic claims, and expiring leases protect
  against duplicate job creation and concurrent sends. Stale preparation is
  reclaimed. An interrupted or partial send may have been accepted by SMTP2GO,
  so it is recorded as failed and investigated through provider activity using
  the stable `<caldiy-minutes-BOOKING_UID@SENDER_DOMAIN>` message ID.
  Never reset an uncertain or completed send for automatic replay.
- Terminal failures attempt a separate message to the four organizers. If the
  alert fails, the job retains its failure details and the notification error.
  Successful sends do not generate an alert.
- For HTTP 503, inspect the web logs and
  `sudo journalctl -u caldiy-dev-meeting-minutes.service`. Missing setting names
  are logged without values. For a missing transcript, verify the booking's
  transcription status, expiry, and web identity's bucket read permissions.
  For SMTP errors, inspect the SMTP user, verified sender, and provider activity.
- For a smoke test, use a new test booking with controlled recipients. Start
  and stop transcription during the call and wait for the scheduled end time.
  Check the job and SMTP2GO activity for one message, and confirm the test inbox
  receives the same minutes.

## Run automated checks

The unit suite mocks Gemini, SMTP2GO and bucket reads. For the worker suite,
use a disposable PostgreSQL database named `caldiy_minutes_test` reachable at
`127.0.0.1`. Set `DATABASE_URL`, `DATABASE_DIRECT_URL` and
`MEETING_MINUTES_TEST_DATABASE_URL` to that same URL. Run the migration and test
commands from the repository root.

```sh
yarn workspace @calcom/prisma generate-schemas
yarn workspace @calcom/prisma db-deploy
TZ=UTC yarn vitest run apps/web/lib/video/meeting-minutes
```
