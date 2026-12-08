"use client";

import { useLocale } from "@calcom/lib/hooks/useLocale";
import { useDaily, useDailyEvent } from "@daily-co/daily-react";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

const segmentSchema = z.object({
  id: z.number(),
  startMs: z.number(),
  name: z.string(),
  text: z.string(),
  gap: z.boolean(),
});
const statusSchema = z.object({
  status: z.enum(["PENDING", "RUNNING", "FINALIZING", "READY", "PARTIAL", "FAILED"]).nullable(),
  stopRequested: z.boolean(),
  workerSessionId: z.string().nullable(),
  downloadable: z.boolean(),
  segments: z.array(segmentSchema),
});
const captionSchema = z.object({
  type: z.literal("cal-soniox-caption"),
  streamId: z.string(),
  name: z.string(),
  text: z.string(),
});

export function SonioxTranscription({
  bookingUid,
  grant,
  organizer,
}: {
  bookingUid: string;
  grant: string;
  organizer: boolean;
}) {
  const { t } = useLocale();
  const daily = useDaily();
  const [meetingId, setMeetingId] = useState("");
  const [status, setStatus] = useState<z.infer<typeof statusSchema>>();
  const [segments, setSegments] = useState<z.infer<typeof segmentSchema>[]>([]);
  const [captions, setCaptions] = useState<Record<string, z.infer<typeof captionSchema>>>({});
  const [showHistory, setShowHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const cursor = useRef(0);
  const connected = useRef(false);

  useDailyEvent("joined-meeting", () => {
    connected.current = true;
    setMeetingId(daily?.meetingSessionSummary().id ?? "");
  });
  useDailyEvent("left-meeting", () => {
    connected.current = false;
    setCaptions({});
    if (!organizer) setMeetingId("");
  });
  useDailyEvent("app-message", (event) => {
    if (!connected.current || event.fromId !== status?.workerSessionId) return;
    const result = captionSchema.safeParse(event.data);
    if (!result.success) return;
    const { streamId, text } = result.data;
    setCaptions((previous) => {
      const next = { ...previous };
      if (text) next[streamId] = result.data;
      else delete next[streamId];
      return next;
    });
  });

  useEffect(() => {
    if (!daily) return;
    const check = () => {
      if (daily.meetingState() !== "joined-meeting") return;
      connected.current = true;
      const id = daily.meetingSessionSummary().id;
      if (id) setMeetingId(id);
    };
    check();
    const timer = setInterval(check, 1000);
    return () => clearInterval(timer);
  }, [daily]);

  useEffect(() => {
    if (!meetingId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    cursor.current = 0;
    setSegments([]);
    let meetingGrant = grant;
    let refreshAt = 0;
    const poll = async () => {
      try {
        if (!organizer && Date.now() >= refreshAt) {
          const sessionId = daily?.participants().local?.session_id;
          if (!sessionId) return;
          const response = await fetch("/api/video/transcription/authorize", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Transcription-Grant": grant },
            body: JSON.stringify({ bookingUid, meetingId, sessionId }),
            signal: controller.signal,
          });
          if (!response.ok) return;
          meetingGrant = z.object({ grant: z.string() }).parse(await response.json()).grant;
          refreshAt = Date.now() + 4 * 60_000;
        }
        const query = new URLSearchParams({ bookingUid, meetingId, after: String(cursor.current) });
        const response = await fetch(`/api/video/transcription/history?${query}`, {
          headers: { "X-Transcription-Grant": meetingGrant },
          signal: controller.signal,
        });
        if (!response.ok) return;
        const next = statusSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        setStatus(next);
        if (next.status !== "RUNNING") setCaptions({});
        const last = next.segments.at(-1);
        if (last) {
          cursor.current = last.id;
          setSegments((previous) => [...previous, ...next.segments]);
        }
      } catch {
        // Retain the last known status while retrying an intermittent failure.
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [bookingUid, daily, grant, meetingId, organizer]);

  const running = status?.status === "PENDING" || status?.status === "RUNNING";
  const finalizing = status?.status === "FINALIZING" || (running && status?.stopRequested);
  const command = async () => {
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/video/transcription/${running ? "stop" : "start"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingUid, meetingId }),
      });
      if (!response.ok) setFailed(true);
      else
        setStatus({
          status: running ? "RUNNING" : "PENDING",
          stopRequested: running,
          workerSessionId: status?.workerSessionId ?? null,
          downloadable: status?.downloadable ?? false,
          segments: [],
        });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  if (!meetingId || (!organizer && !running && !segments.length)) return null;
  const downloadQuery = new URLSearchParams({ bookingUid, meetingId });
  const latest = Object.values(captions).slice(-4);
  return (
    <section
      className="fixed right-3 bottom-24 z-20 w-[min(25rem,calc(100%-1.5rem))] rounded-md bg-black/90 p-3 text-sm text-white"
      aria-label={t("soniox_transcription")}>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {organizer && connected.current && (
          <button
            type="button"
            className="rounded border border-white/60 px-2 py-1 disabled:opacity-60"
            disabled={busy || finalizing || !status}
            onClick={() => void command()}>
            {t(running ? "soniox_stop" : "soniox_start")}
          </button>
        )}
        {segments.length > 0 && (
          <button
            type="button"
            className="underline"
            aria-expanded={showHistory}
            onClick={() => setShowHistory(!showHistory)}>
            {t("soniox_caption_history")}
          </button>
        )}
        {organizer && status?.downloadable && (
          <a className="underline" href={`/api/video/transcription/download?${downloadQuery}`}>
            {t("soniox_download")}
          </a>
        )}
      </div>
      {(running || finalizing) && <p role="status">{t(finalizing ? "soniox_finalizing" : "soniox_live")}</p>}
      {status?.status === "PARTIAL" && <p role="status">{t("soniox_partial")}</p>}
      {(failed || status?.status === "FAILED") && <p role="alert">{t("soniox_failed")}</p>}
      {showHistory && (
        <ol className="mt-2 max-h-48 overflow-auto">
          {segments.map(({ id, startMs, name, text, gap }) => (
            <li key={id}>
              <time>{new Date(startMs).toISOString().slice(11, 19)}</time> <strong>{name}</strong>{" "}
              {gap ? t("soniox_gap") : text}
            </li>
          ))}
        </ol>
      )}
      <div aria-live="polite">
        {latest.map(({ streamId, name, text }) => (
          <p key={streamId}>
            <strong>{name}</strong> {text}
          </p>
        ))}
      </div>
    </section>
  );
}
