import { randomUUID } from "node:crypto";
import { fetcher } from "@calcom/app-store/dailyvideo/lib/dailyApiFetcher";
import { ErrorWithCode } from "@calcom/lib/errors";
import prisma from "@calcom/prisma";
import { z } from "zod";
import { writeTranscript } from "./storage";

export const captureLimitMs = 2 * 60 * 60 * 1000;
const retentionMs = 90 * 24 * 60 * 60 * 1000;
const leaseMs = 90_000;
const activeStatuses = ["PENDING", "RUNNING", "FINALIZING"] as const;
const publicFields = { id: true, status: true, workerSessionId: true, stopRequested: true, objectName: true };

export const dailyId = z.string().uuid();

export async function dailyMeeting(id: string) {
  return z
    .object({ room: z.string(), start_time: z.number(), ongoing: z.boolean() })
    .parse(await fetcher(`/meetings/${id}`, { cache: "no-store", signal: AbortSignal.timeout(8000) }));
}

export async function isPresent(room: string, meetingId: string, sessionId: string, identity: string) {
  const response = z
    .object({
      data: z.array(
        z.object({
          id: z.string(),
          mtgSessionId: z.string(),
          userId: z.union([z.string(), z.number()]).nullable().optional(),
        })
      ),
    })
    .parse(
      await fetcher(`/rooms/${encodeURIComponent(room)}/presence`, {
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      })
    );
  return response.data.some(
    (participant) =>
      participant.id === sessionId &&
      participant.mtgSessionId === meetingId &&
      String(participant.userId) === identity
  );
}

export async function dailyToken(roomName: string, expiresAt: Date, userId: string, worker = false) {
  const properties = {
    room_name: roomName,
    exp: Math.floor(expiresAt.getTime() / 1000),
    user_id: userId,
    ...(worker
      ? {
          user_name: "Transcription",
          start_audio_off: true,
          start_video_off: true,
          eject_at_token_exp: true,
          permissions: { canSend: false },
        }
      : {}),
  };
  return z.object({ token: z.string() }).parse(
    await fetcher("/meeting-tokens", {
      method: "POST",
      body: JSON.stringify({ properties }),
      signal: AbortSignal.timeout(8000),
    })
  ).token;
}

export async function startCapture(
  bookingUid: string,
  id: string,
  roomName: string,
  roomUrl: string,
  title: string
) {
  const meeting = await dailyMeeting(id);
  const startedAt = new Date(meeting.start_time * 1000);
  if (!meeting.ongoing || meeting.room !== roomName || Date.now() >= startedAt.getTime() + captureLimitMs) {
    throw ErrorWithCode.Factory.BadRequest("The Daily meeting is unavailable for transcription");
  }
  return queueCapture(bookingUid, id, roomName, roomUrl, title, startedAt);
}

export function startJitsiCapture(bookingUid: string, room: string, origin: string, title: string) {
  return queueCapture(bookingUid, room, `jitsi:${room}`, `${origin}/${room}`, title, new Date());
}

async function queueCapture(
  bookingUid: string,
  id: string,
  roomName: string,
  roomUrl: string,
  title: string,
  startedAt: Date
) {
  await prisma.$transaction(async (tx) => {
    await tx.meetingTranscription.createMany({
      data: {
        bookingUid,
        dailyMeetingId: id,
        roomName,
        roomUrl,
        title,
        startedAt,
        expiresAt: new Date(Date.now() + retentionMs),
      },
      skipDuplicates: true,
    });
    const existing = await tx.meetingTranscription.findUniqueOrThrow({
      where: { dailyMeetingId: id },
      select: { bookingUid: true },
    });
    if (existing.bookingUid !== bookingUid) throw ErrorWithCode.Factory.Forbidden();
    await tx.meetingTranscription.updateMany({
      where: { dailyMeetingId: id, status: { in: ["READY", "PARTIAL", "FAILED"] } },
      data: { status: "PENDING", stopRequested: false, captureVersion: { increment: 1 } },
    });
  });
}

export function stopCapture(bookingUid: string, id: string) {
  return prisma.meetingTranscription.updateMany({
    where: { bookingUid, dailyMeetingId: id, status: { in: ["PENDING", "RUNNING"] } },
    data: { stopRequested: true },
  });
}

export async function saveJitsiParticipants(
  bookingUid: string,
  room: string,
  participants: { id: string; name: string }[]
) {
  if (!participants.length) return;
  await prisma.$transaction(async (tx) => {
    const capture = await tx.meetingTranscription.findFirst({
      where: {
        bookingUid,
        dailyMeetingId: room,
        roomName: `jitsi:${room}`,
        status: { in: [...activeStatuses] },
      },
      select: { id: true },
    });
    if (!capture) return;
    for (const { id: identity, name: displayName } of participants) {
      await tx.transcriptionParticipant.upsert({
        where: { transcriptionId_identity: { transcriptionId: capture.id, identity } },
        create: { transcriptionId: capture.id, identity, displayName },
        update: { displayName },
        select: { id: true },
      });
    }
  });
}

export async function latestTranscriptDownload(bookingUid: string) {
  const capture = await prisma.meetingTranscription.findFirst({
    where: { bookingUid, expiresAt: { gt: new Date() }, objectName: { not: null } },
    orderBy: { startedAt: "desc" },
    select: { dailyMeetingId: true },
  });
  if (!capture) return null;
  const query = new URLSearchParams({ bookingUid, meetingId: capture.dailyMeetingId });
  return `/api/video/transcription/download?${query}`;
}

export async function captureStatus(bookingUid: string, id: string | undefined, after: number) {
  const capture = await prisma.meetingTranscription.findFirst({
    where: { bookingUid, dailyMeetingId: id, expiresAt: { gt: new Date() } },
    orderBy: { startedAt: "desc" },
    select: publicFields,
  });
  if (!capture)
    return { status: null, stopRequested: false, workerSessionId: null, downloadable: false, segments: [] };
  const segments = await prisma.transcriptionSegment.findMany({
    where: { id: { gt: after }, stream: { participant: { transcriptionId: capture.id } } },
    orderBy: { id: "asc" },
    take: 200,
    select: {
      id: true,
      startMs: true,
      endMs: true,
      text: true,
      gap: true,
      stream: { select: { participant: { select: { displayName: true } } } },
    },
  });
  return {
    status: capture.status,
    stopRequested: capture.stopRequested,
    workerSessionId: capture.workerSessionId,
    downloadable: Boolean(capture.objectName),
    segments: segments.map(({ stream, ...segment }) => ({
      ...segment,
      name: stream.participant.displayName,
    })),
  };
}

export async function claimCapture(jitsiRoom?: string) {
  const now = new Date();
  await prisma.meetingTranscription.deleteMany({ where: { expiresAt: { lte: now } } });
  const job = await prisma.meetingTranscription.findFirst({
    where: {
      status: { in: [...activeStatuses] },
      AND: [
        { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }] },
        jitsiRoom
          ? { roomName: `jitsi:${jitsiRoom}` }
          : {
              OR: [
                { roomName: { not: { startsWith: "jitsi:" } } },
                { status: "FINALIZING" },
                { stopRequested: true },
                { startedAt: { lte: new Date(now.getTime() - captureLimitMs) } },
              ],
            },
      ],
    },
    orderBy: { startedAt: "asc" },
    select: {
      id: true,
      status: true,
      startedAt: true,
      roomUrl: true,
      roomName: true,
      dailyMeetingId: true,
      leaseId: true,
      stopRequested: true,
    },
  });
  if (!job) return null;

  const leaseId = randomUUID();
  const recover = job.status === "RUNNING";
  const deadline = job.startedAt.getTime() + captureLimitMs;
  const finalize = job.stopRequested || job.status === "FINALIZING" || Date.now() >= deadline;
  const result = await prisma.meetingTranscription.updateMany({
    where: {
      id: job.id,
      status: job.status,
      leaseId: job.leaseId,
      OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lt: now } }],
    },
    data: {
      leaseId,
      leaseExpiresAt: new Date(Date.now() + leaseMs),
      workerSessionId: null,
      status: finalize ? "FINALIZING" : "RUNNING",
      partial: recover ? true : undefined,
    },
  });
  if (!result.count) return null;
  const claimed = {
    id: job.id,
    dailyMeetingId: job.dailyMeetingId,
    startedAt: job.startedAt.getTime(),
    deadline,
    roomUrl: job.roomUrl,
    leaseId,
  };
  if (job.roomName.startsWith("jitsi:")) return { ...claimed, token: null, jitsi: !finalize };
  if (finalize) return { ...claimed, token: null };
  try {
    const meeting = await dailyMeeting(job.dailyMeetingId);
    if (!meeting.ongoing || meeting.room !== job.roomName) return { ...claimed, token: null };
    const token = await dailyToken(
      job.roomName,
      new Date(deadline + 60_000),
      `bot-${job.id.slice(0, 32)}`,
      true
    );
    return { ...claimed, token };
  } catch {
    await prisma.meetingTranscription.updateMany({
      where: { id: job.id, leaseId },
      data: { status: "FINALIZING", partial: true },
    });
    return { ...claimed, token: null };
  }
}

const leaseEvent = z.object({ id: dailyId, leaseId: dailyId });
const segment = z.object({
  sequence: z.number().int().nonnegative(),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().nonnegative(),
  text: z.string().max(12000),
  language: z.string().max(32).optional(),
  gap: z.boolean().optional(),
});
export const workerEvent = z.discriminatedUnion("type", [
  leaseEvent.extend({ type: z.literal("heartbeat"), workerSessionId: dailyId.optional() }),
  leaseEvent.extend({
    type: z.literal("stream"),
    streamId: dailyId,
    dailyParticipantId: dailyId,
    identity: z.string().min(1).max(128),
    name: z.string().max(200),
    offsetMs: z.number().int().nonnegative(),
  }),
  leaseEvent.extend({ type: z.literal("segments"), streamId: dailyId, segments: z.array(segment).max(100) }),
  leaseEvent.extend({ type: z.literal("finish"), partial: z.boolean() }),
]);

function timestamp(ms: number) {
  return new Date(ms).toISOString().slice(11, 19);
}

export async function processWorkerEvent(event: z.infer<typeof workerEvent>) {
  const { id, leaseId } = event;
  const lease = { id, leaseId, leaseExpiresAt: { gt: new Date() }, status: { in: [...activeStatuses] } };
  const result = await prisma.$transaction(
    async (tx) => {
      // Every write takes the lease row lock so a replacement worker cannot race an expired owner.
      const { count } = await tx.meetingTranscription.updateMany({
        where: lease,
        data: { leaseExpiresAt: new Date(Date.now() + leaseMs) },
      });
      if (!count) throw ErrorWithCode.Factory.Forbidden("Capture lease is no longer valid");
      if (event.type === "heartbeat") {
        return tx.meetingTranscription.update({
          where: { id },
          data: { workerSessionId: event.workerSessionId },
          select: { stopRequested: true },
        });
      }
      if (event.type === "stream") {
        const participant = await tx.transcriptionParticipant.upsert({
          where: { transcriptionId_identity: { transcriptionId: id, identity: event.identity } },
          create: { transcriptionId: id, identity: event.identity, displayName: event.name },
          update: {},
          select: { id: true },
        });
        await tx.transcriptionStream.upsert({
          where: { id: event.streamId },
          create: {
            id: event.streamId,
            participantId: participant.id,
            dailyParticipantId: event.dailyParticipantId,
            offsetMs: event.offsetMs,
          },
          update: {},
          select: { id: true },
        });
      }
      if (event.type === "segments") {
        const stream = await tx.transcriptionStream.findFirst({
          where: { id: event.streamId, participant: { transcriptionId: id } },
          select: { id: true },
        });
        if (!stream) throw ErrorWithCode.Factory.NotFound();
        await tx.transcriptionSegment.createMany({
          data: event.segments.map((segment) => ({ ...segment, streamId: stream.id })),
          skipDuplicates: true,
        });
      }
      if (event.type === "finish") {
        return tx.meetingTranscription.update({
          where: { id },
          data: { status: "FINALIZING", ...(event.partial && { partial: true }) },
          select: {
            bookingUid: true,
            dailyMeetingId: true,
            roomName: true,
            title: true,
            captureVersion: true,
            startedAt: true,
            partial: true,
            participants: {
              select: {
                id: true,
                displayName: true,
                streams: {
                  select: { segments: { select: { startMs: true, endMs: true, text: true, gap: true } } },
                },
              },
            },
          },
        });
      }
      return { ok: true };
    },
    { timeout: 15_000 }
  );

  if (!("participants" in result)) return result;
  const sections = result.participants.map((participant) => {
    const entries = participant.streams
      .flatMap(({ segments }) => segments)
      .sort((a, b) => a.startMs - b.startMs);
    const utterances: typeof entries = [];
    for (const entry of entries) {
      const last = utterances.at(-1);
      if (!entry.gap && last && !last.gap && entry.startMs - last.endMs < 750) {
        last.text += entry.text;
        last.endMs = Math.max(last.endMs, entry.endMs);
      } else {
        utterances.push({ ...entry });
      }
    }
    const lines = utterances.map(
      ({ startMs, endMs, gap, text }) =>
        `[${timestamp(startMs)} – ${timestamp(endMs)}]\n${gap ? "[Audio capture gap]" : text.trim()}`
    );
    return [
      `Participant: ${participant.displayName.replace(/[\r\n]/g, " ")}`,
      `Participant reference: ${participant.id}`,
      "",
      lines.join("\n\n") || "No speech detected.",
    ].join("\n");
  });
  const objectName = `transcripts/${result.bookingUid}/${result.dailyMeetingId}/${result.captureVersion}/transcript.txt`;
  const header = [
    `Meeting: ${result.title}`,
    `Date: ${result.startedAt.toISOString()}`,
    `Capture status: ${result.partial ? "Partial (capture interrupted)" : "Complete"}`,
    result.roomName.startsWith("jitsi:")
      ? "Timestamp basis: elapsed capture time"
      : "Timestamp basis: elapsed meeting time",
  ];
  await writeTranscript(objectName, [header.join("\n"), ...sections].join("\n\n"));
  await prisma.meetingTranscription.updateMany({
    where: lease,
    data: {
      objectName,
      status: result.partial ? "PARTIAL" : "READY",
      workerSessionId: null,
      leaseId: null,
      leaseExpiresAt: null,
    },
  });
  return { ok: true };
}
