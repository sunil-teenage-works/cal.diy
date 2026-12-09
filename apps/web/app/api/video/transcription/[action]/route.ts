import { randomUUID } from "node:crypto";
import process from "node:process";
import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { getCalVideoReference } from "@calcom/features/get-cal-video-reference";
import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import prisma from "@calcom/prisma";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { findJitsiBooking, jitsiJoinWindow, jitsiOrigin, jitsiRoomId } from "@lib/video/jitsi";
import { captionGrant, equalSecret, readGrant, transcriptionEnabled } from "@lib/video/transcription/access";
import {
  captureStatus,
  claimCapture,
  dailyId,
  dailyToken,
  isPresent,
  processWorkerEvent,
  saveJitsiParticipants,
  startCapture,
  startJitsiCapture,
  stopCapture,
  workerEvent,
} from "@lib/video/transcription/capture";
import { readTranscript } from "@lib/video/transcription/storage";
import { cookies, headers } from "next/headers";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";

type RouteContext = { params: Promise<{ action: string }> };
const bookingId = z.string().min(1).max(100);
const cacheHeaders = { "Cache-Control": "private, no-store" };
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: cacheHeaders });

async function organizerBooking(uid: string) {
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (!session?.user.id || session.user.impersonatedBy) return null;
  return prisma.booking.findFirst({
    where: { uid, userId: session.user.id },
    select: {
      uid: true,
      title: true,
      status: true,
      eventType: {
        select: {
          calVideoSettings: { select: { disableTranscriptionForOrganizer: true } },
        },
      },
      references: {
        where: { type: "daily_video" },
        orderBy: { id: "asc" },
        select: { id: true, uid: true, type: true, meetingUrl: true, meetingPassword: true },
      },
    },
  });
}

function failure(error: unknown) {
  if (error instanceof z.ZodError || error instanceof SyntaxError)
    return json({ error: "Invalid request" }, 400);
  if (error instanceof ErrorWithCode) {
    if (error.code === ErrorCode.BadRequest) return json({ error: error.message }, 400);
    if (error.code === ErrorCode.Forbidden) return json({ error: "Forbidden" }, 403);
    if (error.code === ErrorCode.NotFound) return json({ error: "Not found" }, 404);
  }
  console.error("Video transcription request failed", error instanceof Error ? error.name : "UnknownError");
  return json({ error: "Transcription request failed" }, 500);
}

export async function POST(req: NextRequest, context: RouteContext) {
  if (!transcriptionEnabled()) return json({ error: "Not found" }, 404);
  const { action } = await context.params;
  try {
    if (action === "worker") {
      const expected = `Bearer ${process.env.TRANSCRIPTION_WORKER_SECRET}`;
      if (!equalSecret(req.headers.get("authorization") ?? "", expected))
        return json({ error: "Forbidden" }, 403);
      const payload: unknown = await req.json();
      const claim = z.object({ type: z.literal("claim"), room: jitsiRoomId.optional() }).safeParse(payload);
      if (claim.success) return json(await claimCapture(claim.data.room));
      return json(await processWorkerEvent(workerEvent.parse(payload)));
    }
    if (req.headers.get("origin") !== new URL(process.env.NEXT_PUBLIC_WEBAPP_URL ?? req.url).origin) {
      return json({ error: "Forbidden" }, 403);
    }
    if (action === "jitsi-start" || action === "jitsi-stop") {
      const { room, participants } = z
        .object({
          room: jitsiRoomId,
          participants: z
            .array(
              z.object({
                id: z.string().regex(/^[a-z0-9-]{1,64}$/i),
                name: z.string().trim().min(1).max(200),
              })
            )
            .max(10)
            .default([]),
        })
        .parse(await req.json());
      const origin = jitsiOrigin();
      const booking = await findJitsiBooking(room);
      if (!origin || !booking || booking.status !== "ACCEPTED") return json({ error: "Not found" }, 404);
      if (!(await organizerBooking(booking.uid))) return json({ error: "Forbidden" }, 403);
      if (action === "jitsi-stop") {
        await saveJitsiParticipants(booking.uid, room, participants);
        await stopCapture(booking.uid, room);
      } else {
        const { opensAt, closesAt } = jitsiJoinWindow(booking);
        if (
          Date.now() < opensAt ||
          Date.now() >= closesAt ||
          booking.eventType?.calVideoSettings?.disableTranscriptionForOrganizer
        )
          return json({ error: "Forbidden" }, 403);
        await startJitsiCapture(booking.uid, room, origin, booking.title);
        await saveJitsiParticipants(booking.uid, room, participants);
      }
      return json({ ok: true });
    }
    if (action === "authorize") {
      const { bookingUid, meetingId, sessionId } = z
        .object({ bookingUid: bookingId, meetingId: dailyId, sessionId: dailyId })
        .parse(await req.json());
      const grant = readGrant(req.headers.get("x-transcription-grant"), bookingUid);
      if (!grant || grant.identity === "anonymous") return json({ error: "Forbidden" }, 403);
      const booking = await prisma.booking.findUnique({
        where: { uid: bookingUid },
        select: {
          references: {
            where: { type: "daily_video" },
            orderBy: { id: "desc" },
            take: 1,
            select: { uid: true },
          },
        },
      });
      const room = booking?.references[0]?.uid;
      if (!room || !(await isPresent(room, meetingId, sessionId, grant.identity)))
        return json({ error: "Forbidden" }, 403);
      return json({ grant: captionGrant(bookingUid, grant.identity, Date.now() + 5 * 60_000, meetingId) });
    }
    if (action === "admit") {
      const { bookingUid } = z.object({ bookingUid: bookingId }).parse(await req.json());
      const grant = readGrant(req.headers.get("x-transcription-grant"), bookingUid);
      if (grant?.identity !== "anonymous") return json({ error: "Forbidden" }, 403);
      const booking = await prisma.booking.findUnique({
        where: { uid: bookingUid },
        select: {
          status: true,
          eventType: { select: { calVideoSettings: { select: { requireEmailForGuests: true } } } },
          references: {
            where: { type: "daily_video" },
            orderBy: { id: "asc" },
            select: { id: true, uid: true, type: true, meetingUrl: true, meetingPassword: true },
          },
        },
      });
      const reference = booking && getCalVideoReference(booking.references);
      if (
        !booking ||
        !reference?.meetingUrl ||
        booking.status !== "ACCEPTED" ||
        booking.eventType?.calVideoSettings?.requireEmailForGuests
      ) {
        return json({ error: "Forbidden" }, 403);
      }
      const cookieName = `cal-transcription-${bookingUid}`;
      const saved = readGrant(req.cookies.get(cookieName)?.value, bookingUid);
      const identity = saved?.identity.startsWith("anon-")
        ? saved.identity
        : `anon-${randomUUID().slice(0, 32)}`;
      const token = await dailyToken(reference.uid, new Date(grant.expires), identity);
      const access = captionGrant(bookingUid, identity, grant.expires);
      const response = json({ token, grant: access });
      if (access)
        response.cookies.set(cookieName, access, {
          httpOnly: true,
          secure: req.headers.get("origin")?.startsWith("https:"),
          sameSite: "lax",
          expires: new Date(grant.expires),
          path: "/api/video/transcription",
        });
      return response;
    }
    if (action !== "start" && action !== "stop") return json({ error: "Not found" }, 404);
    const { bookingUid, meetingId } = z
      .object({ bookingUid: bookingId, meetingId: dailyId })
      .parse(await req.json());
    const booking = await organizerBooking(bookingUid);
    if (!booking || booking.status !== "ACCEPTED") return json({ error: "Forbidden" }, 403);
    if (action === "stop") {
      await stopCapture(booking.uid, meetingId);
    } else {
      if (booking.eventType?.calVideoSettings?.disableTranscriptionForOrganizer)
        return json({ error: "Forbidden" }, 403);
      const reference = getCalVideoReference(booking.references);
      if (!reference?.meetingUrl) return json({ error: "Not found" }, 404);
      await startCapture(booking.uid, meetingId, reference.uid, reference.meetingUrl, booking.title);
    }
    return json({ ok: true });
  } catch (error) {
    return failure(error);
  }
}

export async function GET(req: NextRequest, context: RouteContext) {
  if (!transcriptionEnabled()) return json({ error: "Not found" }, 404);
  const { action } = await context.params;
  try {
    const uid = bookingId.parse(req.nextUrl.searchParams.get("bookingUid"));
    const id = dailyId.optional().parse(req.nextUrl.searchParams.get("meetingId") ?? undefined);
    if (action === "download") {
      if (!(await organizerBooking(uid))) return json({ error: "Forbidden" }, 403);
      const capture = await prisma.meetingTranscription.findFirst({
        where: {
          bookingUid: uid,
          dailyMeetingId: id,
          expiresAt: { gt: new Date() },
          objectName: { not: null },
        },
        orderBy: { startedAt: "desc" },
        select: { objectName: true },
      });
      if (!capture?.objectName) return json({ error: "Not found" }, 404);
      const object = await readTranscript(capture.objectName);
      if (!object.ok)
        return json({ error: "Transcript download unavailable" }, object.status === 404 ? 404 : 502);
      return new NextResponse(object.body, {
        headers: {
          ...cacheHeaders,
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Disposition": 'attachment; filename="transcript.txt"',
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (action !== "status" && action !== "history") return json({ error: "Not found" }, 404);
    const grant = readGrant(req.headers.get("x-transcription-grant"), uid);
    if (!id || (grant?.meetingId !== id && !(await organizerBooking(uid))))
      return json({ error: "Forbidden" }, 403);
    const after = z.coerce
      .number()
      .int()
      .nonnegative()
      .max(2147483647)
      .parse(req.nextUrl.searchParams.get("after") ?? 0);
    return json(await captureStatus(uid, id, after));
  } catch (error) {
    return failure(error);
  }
}
