import { createHmac, timingSafeEqual } from "node:crypto";
import process from "node:process";
import { z } from "zod";

export function equalSecret(first: string, second: string) {
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

export const transcriptionEnabled = () =>
  Boolean(process.env.TRANSCRIPTION_BUCKET && process.env.TRANSCRIPTION_WORKER_SECRET);

const grantSchema = z.object({
  bookingUid: z.string(),
  identity: z.string(),
  expires: z.number(),
  meetingId: z.string().optional(),
});

function sign(value: string) {
  return createHmac("sha256", process.env.TRANSCRIPTION_WORKER_SECRET ?? "")
    .update(value)
    .digest("base64url");
}

export function captionGrant(bookingUid: string, identity: string, expires: number, meetingId?: string) {
  if (!transcriptionEnabled()) return undefined;
  const body = Buffer.from(JSON.stringify({ bookingUid, identity, expires, meetingId })).toString(
    "base64url"
  );
  return `${body}.${sign(body)}`;
}

export function readGrant(token: string | null | undefined, bookingUid: string) {
  if (!token || !transcriptionEnabled() || token.length > 4096) return null;
  const [body, signature, trailing] = token.split(".");
  if (!body || !signature || trailing !== undefined || !equalSecret(signature, sign(body))) return null;
  try {
    const grant = grantSchema.parse(JSON.parse(Buffer.from(body, "base64url").toString()));
    if (grant.bookingUid === bookingUid && grant.expires > Date.now()) return grant;
  } catch {
    return null;
  }
  return null;
}
