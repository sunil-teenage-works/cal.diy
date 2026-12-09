import { randomUUID } from "node:crypto";
import { ErrorWithCode } from "@calcom/lib/errors";
import logger from "@calcom/lib/logger";
import prisma from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/generated/prisma/client";
import { bookingDetails, completedBookings, findBookingCaptures, readCompletedBooking } from "./booking";
import type { MinutesConfig } from "./config";
import { DeliveryError, minutesEmail, sendMinutesEmail } from "./email";
import { generateMinutes, minutesSchema } from "./gemini";
import { loadTranscripts } from "./transcript";

const minute = 60_000;
const leaseDuration = 5 * minute;
const retryDelays = [2 * minute, 10 * minute];
const deliveryUnknown = "SMTP delivery acknowledgement was lost. Check SMTP2GO activity before resolving.";
const jobs = prisma.meetingMinutesJob;
const release = { leaseToken: null, leaseExpiresAt: null };
const clearDraft = { draft: Prisma.DbNull };
const fail = (reason: string) => ({
  ...release,
  ...clearDraft,
  status: "FAILED" as const,
  lastError: reason,
  processedAt: new Date(),
  notificationStatus: "PENDING" as const,
});

function logError(stage: string, bookingId: number, reason: string, error?: unknown) {
  logger.error("Meeting minutes job error", {
    stage,
    bookingId,
    reason,
    stack: error instanceof Error ? error.stack?.split("\n").slice(1).join("\n") : undefined,
  });
}

async function findCompleted(now: Date) {
  // Preserve the activation boundary across restarts and concurrent worker polls.
  await prisma.meetingMinutesActivation.createMany({
    data: { id: 1, activatedAt: now },
    skipDuplicates: true,
  });
  const { activatedAt } = await prisma.meetingMinutesActivation.findUniqueOrThrow({
    where: { id: 1 },
    select: { activatedAt: true },
  });
  const bookings = await prisma.booking.findMany({
    where: { ...completedBookings(now, activatedAt), meetingMinutes: { is: null } },
    orderBy: [{ endTime: "asc" }, { id: "asc" }],
    select: { id: true },
    take: 100,
  });
  if (bookings.length) {
    await jobs.createMany({
      data: bookings.map(({ id }) => ({ bookingId: id, nextAttemptAt: now })),
      skipDuplicates: true,
    });
  }
}

async function recoverExpiredSends(now: Date) {
  const expired = await jobs.findMany({
    where: { status: "SENDING_EMAIL", leaseExpiresAt: { lte: now } },
    select: { bookingId: true, leaseToken: true },
    take: 100,
  });
  for (const job of expired) {
    const result = await jobs.updateMany({
      where: { ...job, status: "SENDING_EMAIL", leaseExpiresAt: { lte: now } },
      data: { ...fail(deliveryUnknown), deliveryErrors: { push: `${now.toISOString()} ${deliveryUnknown}` } },
    });
    if (result.count) logError("recover SMTP send", job.bookingId, deliveryUnknown);
  }
  const notifications = await jobs.updateMany({
    where: { notificationStatus: "SENDING", leaseExpiresAt: { lte: now } },
    data: { ...release, notificationStatus: "FAILED", notificationError: deliveryUnknown },
  });
  if (notifications.count)
    logger.error("Meeting minutes failure notifications lost their SMTP acknowledgement", {
      count: notifications.count,
    });
}

async function handleBooking(bookingId: number, config: MinutesConfig, now: Date) {
  const leaseToken = randomUUID();
  const pending = { status: "PENDING", nextAttemptAt: { lte: now } } as const;
  const expired = { status: "PROCESSING", leaseExpiresAt: { lte: now } } as const;
  const claimed = await jobs.updateMany({
    where: { bookingId, OR: [pending, expired] },
    data: { status: "PROCESSING", leaseToken, leaseExpiresAt: new Date(Date.now() + leaseDuration) },
  });
  if (!claimed.count) return;
  const owner = { bookingId, leaseToken, status: "PROCESSING" } as const;
  const job = await jobs.findUniqueOrThrow({
    where: { bookingId },
    select: { draft: true, generationFailures: true, deliveryAttempts: true },
  });
  const booking = await readCompletedBooking(bookingId, now);
  if (!booking) {
    await jobs.updateMany({
      where: owner,
      data: { ...release, ...clearDraft, status: "SKIPPED", processedAt: new Date() },
    });
    return;
  }

  let message: ReturnType<typeof minutesEmail>;
  let to: string[];
  try {
    const details = bookingDetails(booking, config);
    to = details.to;
    let minutes = minutesSchema.safeParse(job.draft);
    if (!minutes.success) {
      const captures = await findBookingCaptures(booking, now);
      const active = captures.some(
        ({ status }) => status === "PENDING" || status === "RUNNING" || status === "FINALIZING"
      );
      if (active && now.getTime() < booking.endTime.getTime() + 125 * minute) {
        await jobs.updateMany({
          where: owner,
          data: { ...release, status: "PENDING", nextAttemptAt: new Date(now.getTime() + minute) },
        });
        return;
      }
      const sources = captures.flatMap((capture) =>
        capture.objectName
          ? [{ ...capture, objectName: capture.objectName, partial: capture.partial || active }]
          : []
      );
      if (!sources.length)
        throw ErrorWithCode.Factory.NotFound("No stored Jitsi transcript is available for this booking");
      const transcript = await loadTranscripts(sources, details.context.participants);
      const generated = await generateMinutes(config, details.context, transcript);
      const saved = await jobs.updateMany({
        where: owner,
        data: { draft: generated, transcriptRefs: sources.map(({ objectName }) => objectName) },
      });
      if (!saved.count) return;
      minutes = { success: true, data: generated };
    }
    message = minutesEmail(details.email, minutes.data);
  } catch (error) {
    const reason = error instanceof ErrorWithCode ? error.message : "Minutes preparation failed";
    const delay = retryDelays[job.generationFailures];
    logError("prepare", bookingId, reason, error);
    await jobs.updateMany({
      where: owner,
      data: {
        ...(delay
          ? {
              ...release,
              status: "PENDING",
              lastError: reason,
              nextAttemptAt: new Date(Date.now() + delay),
            }
          : fail(reason)),
        generationFailures: { increment: 1 },
      },
    });
    return;
  }

  const current = await readCompletedBooking(bookingId, new Date());
  if (!current || JSON.stringify(current) !== JSON.stringify(booking)) {
    await jobs.updateMany({
      where: owner,
      data: { ...release, ...clearDraft, status: current ? "PENDING" : "SKIPPED" },
    });
    return;
  }
  const attempt = job.deliveryAttempts + 1;
  const sending = await jobs.updateMany({
    where: { ...owner, leaseExpiresAt: { gt: new Date() }, deliveryAttempts: { lt: 3 } },
    data: {
      status: "SENDING_EMAIL",
      emailSubject: message.subject,
      deliveryAttempts: { increment: 1 },
      leaseExpiresAt: new Date(Date.now() + leaseDuration),
    },
  });
  if (!sending.count) return;
  const senderDomain = config.SMTP_FROM_EMAIL.split("@")[1];
  const inFlight = { bookingId, leaseToken, status: "SENDING_EMAIL" } as const;
  try {
    await sendMinutesEmail(config, {
      ...message,
      to,
      cc: config.MEETING_MINUTES_CC,
      messageId: `<caldiy-minutes-${booking.uid}@${senderDomain}>`,
    });
  } catch (error) {
    const reason = error instanceof DeliveryError ? error.message : deliveryUnknown;
    const delay = error instanceof DeliveryError && error.retryable ? retryDelays[attempt - 1] : undefined;
    logError("send", bookingId, reason, error);
    await jobs.updateMany({
      where: inFlight,
      data: {
        ...(delay
          ? {
              ...release,
              status: "PENDING",
              lastError: reason,
              nextAttemptAt: new Date(Date.now() + delay),
            }
          : fail(reason)),
        deliveryErrors: { push: `${new Date().toISOString()} Attempt ${attempt}: ${reason}` },
      },
    });
    return;
  }
  const sentAt = new Date();
  const recorded = await jobs.updateMany({
    where: inFlight,
    data: { ...release, ...clearDraft, status: "COMPLETED", sentAt, processedAt: sentAt, lastError: null },
  });
  if (recorded.count) logger.info("SMTP2GO accepted meeting minutes", { bookingId, attempt });
}

async function notifyFailure(bookingId: number, config: MinutesConfig) {
  const leaseToken = randomUUID();
  const claim = await jobs.updateMany({
    where: { bookingId, status: "FAILED", notificationStatus: "PENDING" },
    data: { notificationStatus: "SENDING", leaseToken, leaseExpiresAt: new Date(Date.now() + leaseDuration) },
  });
  if (!claim.count) return;
  const job = await jobs.findUniqueOrThrow({
    where: { bookingId },
    select: { lastError: true, booking: { select: { uid: true, title: true } } },
  });
  const owner = { bookingId, leaseToken, notificationStatus: "SENDING" } as const;
  try {
    await sendMinutesEmail(config, {
      to: config.MEETING_MINUTES_CC,
      subject: "Cal.diy meeting minutes delivery failed",
      text: `Meeting: ${job.booking.title}\nBooking: ${job.booking.uid} (ID ${bookingId})\nReason: ${job.lastError}`,
      messageId: `<caldiy-minutes-failed-${job.booking.uid}@${config.SMTP_FROM_EMAIL.split("@")[1]}>`,
    });
  } catch (error) {
    const reason = error instanceof DeliveryError ? error.message : deliveryUnknown;
    logError("notify organizers", bookingId, reason, error);
    await jobs.updateMany({
      where: owner,
      data: { ...release, notificationStatus: "FAILED", notificationError: reason },
    });
    return;
  }
  await jobs.updateMany({ where: owner, data: { ...release, notificationStatus: "SENT" } });
}

export async function processMeetingMinutes(config: MinutesConfig, now = new Date()) {
  await recoverExpiredSends(now);
  await findCompleted(now);
  const ready = await jobs.findMany({
    where: {
      OR: [
        { status: "PENDING", nextAttemptAt: { lte: now } },
        { status: "PROCESSING", leaseExpiresAt: { lte: now } },
      ],
    },
    orderBy: { nextAttemptAt: "asc" },
    select: { bookingId: true },
    take: 5,
  });
  const prepared = await Promise.allSettled(
    ready.map(({ bookingId }) => handleBooking(bookingId, config, now))
  );
  const failed = await jobs.findMany({
    where: { status: "FAILED", notificationStatus: "PENDING" },
    orderBy: { updatedAt: "asc" },
    select: { bookingId: true },
    take: 5,
  });
  const notified = await Promise.allSettled(failed.map(({ bookingId }) => notifyFailure(bookingId, config)));
  const rejected = [...prepared, ...notified].find((result) => result.status === "rejected");
  if (rejected) throw rejected.reason;
}
