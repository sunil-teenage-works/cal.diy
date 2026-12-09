import { createHash, timingSafeEqual } from "node:crypto";
import process from "node:process";
import { ErrorWithCode } from "@calcom/lib/errors";
import { readMinutesConfig } from "@lib/video/meeting-minutes/config";
import { processMeetingMinutes } from "@lib/video/meeting-minutes/worker";

export const runtime = "nodejs";
export const maxDuration = 240;

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  if (
    !secret ||
    !timingSafeEqual(digest(request.headers.get("authorization") ?? ""), digest(`Bearer ${secret}`))
  ) {
    return new Response("Unauthorized", { status: 401 });
  }
  try {
    const config = readMinutesConfig();
    if (!config) return new Response(null, { status: 204 });
    await processMeetingMinutes(config);
    return new Response(null, { status: 204 });
  } catch (error) {
    const reason = error instanceof ErrorWithCode ? error.message : "Check the database and worker state";
    console.error("Meeting minutes worker could not finish its poll", reason);
    return new Response("Meeting minutes worker unavailable", { status: 503 });
  }
}
