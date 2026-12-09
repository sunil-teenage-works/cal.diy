"use client";

import { useLocale } from "@calcom/lib/hooks/useLocale";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";

type JitsiApi = {
  addListener(event: "videoConferenceJoined" | "videoConferenceLeft", callback: () => void): void;
  getParticipantsInfo(): { participantId: string; displayName?: string }[];
  executeCommand(command: "startRecording", options: { transcription: boolean }): void;
  executeCommand(command: "stopRecording", mode: "file", transcription: boolean): void;
  dispose(): void;
};

type JitsiConstructor = new (
  domain: string,
  options: {
    jwt: string;
    roomName: string;
    parentNode: HTMLElement;
    width: string;
    height: string;
    configOverwrite: { disableDeepLinking: boolean };
  }
) => JitsiApi;

type Capture = {
  status: "PENDING" | "RUNNING" | "FINALIZING" | "READY" | "PARTIAL" | "FAILED" | null;
  downloadable: boolean;
  stopRequested: boolean;
};

export function JitsiMeeting({
  origin,
  token,
  room,
  bookingUid,
  grant,
  organizer,
  canTranscribe,
}: {
  origin: string;
  token: string;
  room: string;
  bookingUid: string;
  grant: string | null;
  organizer: boolean;
  canTranscribe: boolean;
}) {
  const { t } = useLocale();
  const frame = useRef<HTMLDivElement>(null);
  const api = useRef<JitsiApi | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [joined, setJoined] = useState(false);
  const [callError, setCallError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [captureError, setCaptureError] = useState(false);
  const [capture, setCapture] = useState<Capture>();
  const query = new URLSearchParams({ bookingUid, meetingId: room }).toString();

  useEffect(() => {
    if (!loaded || !frame.current) return;
    const ExternalAPI = (window as Window & { JitsiMeetExternalAPI?: JitsiConstructor }).JitsiMeetExternalAPI;
    if (!ExternalAPI) {
      setCallError(true);
      return;
    }
    const meeting = new ExternalAPI(new URL(origin).host, {
      roomName: room,
      jwt: token,
      parentNode: frame.current,
      width: "100%",
      height: "100%",
      configOverwrite: { disableDeepLinking: true },
    });
    api.current = meeting;
    meeting.addListener("videoConferenceJoined", () => setJoined(true));
    meeting.addListener("videoConferenceLeft", () => setJoined(false));
    return () => {
      api.current = null;
      meeting.dispose();
    };
  }, [loaded, origin, room, token]);

  useEffect(() => {
    if (!grant || (!joined && !organizer)) return;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/video/transcription/status?${query}`, {
          headers: { "X-Transcription-Grant": grant },
          signal: controller.signal,
        });
        if (response.ok) setCapture(await response.json());
      } catch {
        // Transient lookup failures should not interrupt the call.
      } finally {
        if (!controller.signal.aborted) timeout = setTimeout(refresh, 2000);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timeout);
    };
  }, [grant, joined, organizer, query]);

  const running = capture?.status === "PENDING" || capture?.status === "RUNNING";
  const finalizing = capture?.status === "FINALIZING" || (running && capture?.stopRequested);
  async function toggleTranscription() {
    const meeting = api.current;
    if (!meeting) return;
    setBusy(true);
    setCaptureError(false);
    try {
      const response = await fetch(`/api/video/transcription/jitsi-${running ? "stop" : "start"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          room,
          participants: meeting
            .getParticipantsInfo()
            .filter(
              ({ participantId, displayName }) =>
                /^[a-z0-9-]{1,64}$/i.test(participantId) && displayName?.trim()
            )
            .slice(0, 10)
            .map(({ participantId, displayName }) => ({
              id: participantId,
              name: displayName?.trim().slice(0, 200),
            })),
        }),
      });
      if (!response.ok) throw new Error("Transcription request failed");
      if (running) meeting.executeCommand("stopRecording", "file", true);
      else meeting.executeCommand("startRecording", { transcription: true });
      setCapture((previous) => ({
        status: running ? "RUNNING" : "PENDING",
        stopRequested: running,
        downloadable: previous?.downloadable ?? false,
      }));
    } catch {
      setCaptureError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="fixed inset-0 flex flex-col bg-black text-white">
      <Script
        src={`${origin}/external_api.js`}
        onReady={() => setLoaded(true)}
        onError={() => setCallError(true)}
      />
      {callError && <p role="alert">{t("failed_to_start_web_call_try_again")}</p>}
      <div
        ref={frame}
        className="relative min-h-0 flex-1 overflow-hidden [&_iframe]:absolute [&_iframe]:inset-0 [&_iframe]:size-full [&_iframe]:border-0"
      />
      {(canTranscribe || running || finalizing || captureError) && (
        <section className="flex flex-wrap items-center gap-3 p-3" aria-label={t("soniox_transcription")}>
          {canTranscribe && joined && (
            <button
              type="button"
              className="rounded border border-white/60 px-2 py-1 disabled:opacity-60"
              disabled={busy || finalizing || !capture}
              onClick={() => void toggleTranscription()}>
              {t(running ? "soniox_stop" : "soniox_start")}
            </button>
          )}
          {organizer && capture?.downloadable && (
            <a className="underline" href={`/api/video/transcription/download?${query}`}>
              {t("soniox_download")}
            </a>
          )}
          {(running || finalizing) && (
            <p role="status">{t(finalizing ? "soniox_finalizing" : "soniox_live")}</p>
          )}
          {capture?.status === "PARTIAL" && <p role="status">{t("soniox_partial")}</p>}
          {(captureError || capture?.status === "FAILED") && <p role="alert">{t("soniox_failed")}</p>}
        </section>
      )}
    </main>
  );
}
