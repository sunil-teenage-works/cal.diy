import process from "node:process";
import { ErrorWithCode } from "@calcom/lib/errors";
import { GoogleAuth } from "google-auth-library";

const auth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/devstorage.read_write"] });

async function storage() {
  const bucket = process.env.TRANSCRIPTION_BUCKET;
  const token = await auth.getAccessToken();
  if (!bucket || !token) throw ErrorWithCode.Factory.InternalServerError("Transcript storage is unavailable");
  return { bucket: encodeURIComponent(bucket), headers: { Authorization: `Bearer ${token}` } };
}

export async function writeTranscript(objectName: string, text: string) {
  const { bucket, headers } = await storage();
  const query = new URLSearchParams({ uploadType: "media", name: objectName, ifGenerationMatch: "0" });
  const response = await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?${query}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" },
    body: text,
    signal: AbortSignal.timeout(20_000),
  });
  // Each object name identifies one immutable capture version.
  if (!response.ok && response.status !== 412) {
    throw ErrorWithCode.Factory.InternalServerError(`Transcript upload failed (${response.status})`);
  }
}

export async function readTranscript(objectName: string) {
  const { bucket, headers } = await storage();
  return fetch(
    `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(objectName)}?alt=media`,
    {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    }
  );
}
