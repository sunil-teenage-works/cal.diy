// @vitest-environment node
import { randomUUID } from "node:crypto";
import process from "node:process";
import prisma from "@calcom/prisma";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../app/api/cron/meeting-minutes/route";
import type { MinutesConfig } from "./config";
import { DeliveryError } from "./email";
import type { Minutes } from "./gemini";
import { processMeetingMinutes } from "./worker";

const { submit, read, analyze } = vi.hoisted(() => ({
  submit: vi.fn(),
  read: vi.fn(),
  analyze: vi.fn(),
}));
vi.mock("./email", async (original) => ({
  ...(await original<typeof import("./email")>()),
  sendMinutesEmail: submit,
}));
vi.mock("./gemini", async (original) => ({
  ...(await original<typeof import("./gemini")>()),
  generateMinutes: analyze,
}));
vi.mock("../transcription/storage", () => ({ readTranscript: read }));

const draft: Minutes = {
  meeting_summary: "The participants reviewed the launch.",
  key_discussion_points: [],
  decisions: [],
  action_items: [],
  pending_questions: [],
  transcript_quality: { status: "good", issues: [] },
};
const config: MinutesConfig = {
  CRON_SECRET: "test-secret",
  TRANSCRIPTION_BUCKET: "private-test-bucket",
  MEETING_MINUTES_CC: ["org1@example.test", "org2@example.test", "org3@example.test", "org4@example.test"],
  GEMINI_API_KEY: "test-key",
  GEMINI_MODEL: "gemini-test",
  SMTP_HOST: "mail.smtp2go.com",
  SMTP_PORT: 587,
  SMTP_USERNAME: "user",
  SMTP_PASSWORD: "pass",
  SMTP_FROM_EMAIL: "from@example.test",
  SMTP_FROM_NAME: "Meeting Assistant",
};
const testUrl = process.env.MEETING_MINUTES_TEST_DATABASE_URL;
// The fixtures share Prisma's default connection with the worker and require an isolated test database.
const enabled =
  testUrl &&
  testUrl === process.env.DATABASE_URL &&
  ["127.0.0.1", "localhost"].includes(new URL(testUrl).hostname) &&
  /^\/(caldiy_build|[a-z_]+_test)$/.test(new URL(testUrl).pathname);

const bookingIds: number[] = [];
const captureIds: string[] = [];
const state = (bookingId: number) => prisma.meetingMinutesJob.findUnique({ where: { bookingId } });

async function fixture(status: "ACCEPTED" | "CANCELLED" = "ACCEPTED", future = false, rescheduled = false) {
  const room = randomUUID();
  const organizer = "host@example.test";
  const booking = await prisma.booking.create({
    data: {
      uid: randomUUID(),
      title: "Launch review",
      userPrimaryEmail: organizer,
      status,
      rescheduled,
      startTime: new Date(Date.now() - 120_000),
      endTime: new Date(Date.now() + (future ? 30_000 : -1000)),
      attendees: {
        create: [
          { name: "Client", email: "client@example.test", timeZone: "UTC" },
          { name: "Host", email: organizer.toUpperCase(), timeZone: "UTC" },
        ],
      },
      references: { create: { uid: room, type: "jitsi_video" } },
    },
    select: { id: true, uid: true, endTime: true },
  });
  bookingIds.push(booking.id);
  const objectName = `transcripts/${booking.uid}/${room}/2/transcript.txt`;
  const capture = await prisma.meetingTranscription.create({
    data: {
      bookingUid: booking.uid,
      dailyMeetingId: room,
      roomName: `jitsi:${room}`,
      roomUrl: `https://example.test/${room}`,
      title: "Launch review",
      startedAt: new Date(),
      expiresAt: new Date(Date.now() + 7_200_000),
      objectName,
      status: "READY",
    },
    select: { id: true },
  });
  captureIds.push(capture.id);
  return { ...booking, captureId: capture.id, objectName };
}

async function nextAttempt(bookingId: number) {
  await prisma.meetingMinutesJob.update({ where: { bookingId }, data: { nextAttemptAt: new Date(0) } });
  await processMeetingMinutes(config);
}

describe.skipIf(!enabled)("meeting minutes durable worker", () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    await prisma.meetingMinutesActivation.upsert({
      where: { id: 1 },
      create: { id: 1, activatedAt: new Date(0) },
      update: { activatedAt: new Date(0) },
      select: { id: true },
    });
    read.mockImplementation(
      async () =>
        new Response(
          "Participant: Client\nParticipant reference: client-ref\n\n[00:00:01 – 00:00:03]\nWe reviewed the launch."
        )
    );
    analyze.mockResolvedValue(draft);
    submit.mockResolvedValue(undefined);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (captureIds.length)
      await prisma.meetingTranscription.deleteMany({ where: { id: { in: captureIds.splice(0) } } });
    if (bookingIds.length) await prisma.booking.deleteMany({ where: { id: { in: bookingIds.splice(0) } } });
  });

  afterAll(async () => {
    await prisma.meetingMinutesActivation.deleteMany({ where: { id: 1 } });
    await prisma.$disconnect();
  });

  it("records the first enabled poll and only discovers later completions", async () => {
    await prisma.meetingMinutesActivation.deleteMany({ where: { id: 1 } });
    const historical = await fixture();
    const upcoming = await fixture("ACCEPTED", true);
    const firstPoll = new Date();
    await Promise.all([processMeetingMinutes(config, firstPoll), processMeetingMinutes(config, firstPoll)]);
    const activation = await prisma.meetingMinutesActivation.findUnique({
      where: { id: 1 },
      select: { activatedAt: true },
    });
    expect(activation?.activatedAt).toEqual(firstPoll);
    expect(await state(historical.id)).toBeNull();
    expect(submit).not.toHaveBeenCalled();

    await prisma.booking.update({ where: { id: upcoming.id }, data: { endTime: firstPoll } });
    await processMeetingMinutes(config);
    expect(await state(upcoming.id)).toMatchObject({ status: "COMPLETED" });
    expect(await state(historical.id)).toBeNull();
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("uses the booking boundary, not transcription stop or participant departure", async () => {
    const future = await fixture("ACCEPTED", true);
    await fixture("CANCELLED");
    await fixture("ACCEPTED", false, true);
    await processMeetingMinutes(config);
    expect(await state(future.id)).toBeNull();
    expect(submit).not.toHaveBeenCalled();
    expect(await prisma.meetingMinutesJob.count({ where: { bookingId: { in: bookingIds } } })).toBe(0);

    await prisma.booking.update({ where: { id: future.id }, data: { endTime: new Date(Date.now() - 1000) } });
    for (const [key, value] of Object.entries(config)) {
      vi.stubEnv(key, value instanceof Date ? value.toISOString() : String(value));
    }
    const poll = (secret: string) =>
      POST(
        new Request("http://localhost/api/cron/meeting-minutes", {
          method: "POST",
          headers: { authorization: `Bearer ${secret}` },
        })
      );
    vi.stubEnv("MEETING_MINUTES_ENABLED", "true");
    expect((await poll("incorrect-secret")).status).toBe(401);
    expect(await state(future.id)).toBeNull();
    expect((await poll(config.CRON_SECRET)).status).toBe(204);
    expect(read).toHaveBeenCalledExactlyOnceWith(future.objectName);
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      config,
      expect.objectContaining({
        to: ["host@example.test", "client@example.test"],
        cc: config.MEETING_MINUTES_CC,
        subject: expect.stringContaining("Meeting Minutes: Launch review"),
      })
    );
    expect(await state(future.id)).toMatchObject({
      status: "COMPLETED",
      sentAt: expect.any(Date),
      notificationStatus: null,
    });
  });

  it("waits for the final capture and fences concurrent discovery and delivery", async () => {
    const booking = await fixture();
    await prisma.meetingTranscription.update({
      where: { id: booking.captureId },
      data: { status: "FINALIZING" },
    });
    await processMeetingMinutes(config);
    expect((await state(booking.id))?.status).toBe("PENDING");
    expect(read).not.toHaveBeenCalled();
    await prisma.meetingTranscription.update({ where: { id: booking.captureId }, data: { status: "READY" } });
    await prisma.meetingMinutesJob.update({
      where: { bookingId: booking.id },
      data: { nextAttemptAt: new Date(0) },
    });
    await Promise.all(Array.from({ length: 4 }, () => processMeetingMinutes(config)));
    await processMeetingMinutes(config);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(await state(booking.id)).toMatchObject({ status: "COMPLETED", deliveryAttempts: 1 });
  });

  it("backs off, caches the draft, makes exactly three delivery attempts, and records a failed organizer alert", async () => {
    const booking = await fixture();
    submit.mockRejectedValue(new DeliveryError("SMTP2GO rejected delivery (EAUTH 535)", true));
    await processMeetingMinutes(config);
    expect(await state(booking.id)).toMatchObject({ status: "PENDING", deliveryAttempts: 1 });
    await processMeetingMinutes(config);
    expect(submit).toHaveBeenCalledTimes(1);
    await nextAttempt(booking.id);
    await nextAttempt(booking.id);
    expect(analyze).toHaveBeenCalledTimes(1);
    const result = await state(booking.id);
    expect(result).toMatchObject({
      status: "FAILED",
      deliveryAttempts: 3,
      notificationStatus: "FAILED",
      draft: null,
    });
    expect(result?.deliveryErrors).toHaveLength(3);
    expect(result?.notificationError).toContain("535");
    expect(submit).toHaveBeenCalledTimes(4);
    expect(submit).toHaveBeenLastCalledWith(
      config,
      expect.objectContaining({
        to: config.MEETING_MINUTES_CC,
        text: expect.stringContaining(booking.uid),
      })
    );
    await processMeetingMinutes(config);
    expect(submit).toHaveBeenCalledTimes(4);
  });

  it("reclaims stale processing and never retries stale in-flight SMTP delivery", async () => {
    const eligible = await fixture();
    const uncertain = await fixture();
    await prisma.meetingMinutesJob.createMany({
      data: [
        {
          bookingId: eligible.id,
          status: "PROCESSING",
          leaseToken: "former",
          leaseExpiresAt: new Date(0),
        },
        {
          bookingId: uncertain.id,
          status: "SENDING_EMAIL",
          leaseToken: "former",
          leaseExpiresAt: new Date(0),
          deliveryAttempts: 1,
        },
      ],
    });
    await processMeetingMinutes(config);
    expect(await state(eligible.id)).toMatchObject({ status: "COMPLETED", deliveryAttempts: 1 });
    expect(await state(uncertain.id)).toMatchObject({
      status: "FAILED",
      deliveryAttempts: 1,
      notificationStatus: "SENT",
    });
    expect(submit).toHaveBeenCalledTimes(2);
  });
});
