import { createHmac, randomUUID } from "node:crypto";
import process from "node:process";
import prisma from "@calcom/prisma";
import { z } from "zod";
import { captureLimitMs } from "./transcription/capture";

export const jitsiRoomId = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export function jitsiOrigin() {
  const url = process.env.JITSI_URL;
  if (!url) return null;
  try {
    const address = new URL(url);
    return address.protocol === "https:" ? address.origin : null;
  } catch {
    return null;
  }
}

export async function findJitsiBooking(room: string) {
  const reference = await prisma.bookingReference.findFirst({
    where: { uid: room, type: "jitsi_video", deleted: null },
    select: {
      booking: {
        select: {
          uid: true,
          title: true,
          startTime: true,
          endTime: true,
          status: true,
          userId: true,
          attendees: { select: { email: true, name: true } },
          eventType: {
            select: {
              calVideoSettings: {
                select: { requireEmailForGuests: true, disableTranscriptionForOrganizer: true },
              },
            },
          },
        },
      },
    },
  });
  return reference?.booking ?? null;
}

export function jitsiJoinWindow(booking: { startTime: Date; endTime: Date }) {
  return {
    opensAt: booking.startTime.getTime() - 15 * 60_000,
    closesAt: booking.endTime.getTime() + captureLimitMs,
  };
}

export function jitsiRoomToken(
  origin: string,
  room: string,
  user: { id: number; name?: string | null } | undefined,
  moderator: boolean,
  expires: number
) {
  const secret = process.env.JITSI_JWT_SECRET;
  const issuer = process.env.JITSI_APP_ID;
  if (!secret || !issuer) return null;
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = encode({
    iss: issuer,
    aud: "jitsi",
    sub: new URL(origin).hostname,
    room,
    exp: Math.floor(expires / 1000),
    context: {
      user: { id: user ? String(user.id) : randomUUID(), name: user?.name || undefined, moderator },
    },
  });
  const body = `${encode({ alg: "HS256", typ: "JWT" })}.${claims}`;
  return `${body}.${createHmac("sha256", secret).update(body).digest("base64url")}`;
}
