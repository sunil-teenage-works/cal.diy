import { randomUUID } from "node:crypto";
import process from "node:process";
import { WEBAPP_URL } from "@calcom/lib/constants";
import type { VideoCallData } from "@calcom/types/VideoApiAdapter";

export const JITSI_VIDEO_TYPE = "jitsi_video";
export const JITSI_LOCATION_TYPE = "integrations:jitsi";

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

export function isManagedJitsiConfigured() {
  return !!(jitsiOrigin() && process.env.JITSI_APP_ID && process.env.JITSI_JWT_SECRET);
}

export function createManagedJitsiCall(): VideoCallData {
  const id = randomUUID();
  return { id, type: JITSI_VIDEO_TYPE, password: "", url: new URL(`/video/jitsi/${id}`, WEBAPP_URL).href };
}
