import { Dialog } from "@calcom/features/components/controlled-dialog";
import { APP_NAME, WEBSITE_PRIVACY_POLICY_URL, WEBSITE_TERMS_URL } from "@calcom/lib/constants";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react/trpc";
import { Button } from "@calcom/ui/components/button";
import { DialogClose, DialogContent, DialogFooter } from "@calcom/ui/components/dialog";
import { Switch } from "@calcom/ui/components/form";
import { useState } from "react";

const providers = [
  { type: "google_calendar", label: "Google Calendar" },
  { type: "office365_calendar", label: "Outlook Calendar" },
] as const;

type OverlayProps = {
  enabled: boolean;
  signedIn: boolean;
  startTime: string;
  endTime: string;
  timeZone: string;
  cancelOrFailed: boolean;
  onToggle: (enabled: boolean) => void;
  selection: { date: string; duration: string; layout: string; tz: string; format: string; month: string };
};

export function usePublicMeetingOverlay({ enabled, signedIn, startTime, endTime, timeZone }: OverlayProps) {
  const active = enabled && signedIn;
  const connected = trpc.viewer.calendars.connectedCalendars.useQuery(
    { skipSync: true },
    { enabled: active, retry: false, refetchInterval: active ? 30_000 : false }
  );
  const calendars = (connected.data?.connectedCalendars ?? [])
    .flatMap((item) => {
      const externalId = item.error
        ? undefined
        : (item.primary?.externalId ?? item.calendars?.[0]?.externalId);
      return externalId ? [{ credentialId: item.credentialId, externalId }] : [];
    })
    .slice(0, 50);
  const conflicts = trpc.viewer.meetingLinks.overlay.useQuery(
    { startTime, endTime, timeZone, calendars },
    { enabled: active && calendars.length > 0, retry: false, refetchInterval: active ? 30_000 : false }
  );
  const loading = active && (connected.isPending || (calendars.length > 0 && conflicts.isPending));
  const failed =
    active &&
    (connected.isError ||
      conflicts.isError ||
      (!!connected.data?.connectedCalendars.length && !calendars.length));
  return {
    conflicts: active && !loading && !failed && calendars.length ? (conflicts.data ?? []) : [],
    loading,
    failed,
    disconnected: active && !loading && !calendars.length,
  };
}

export function BookingLegalLinks() {
  const { t } = useLocale();
  return (
    <div className="text-subtle flex gap-3 text-xs">
      <a className="underline" href={WEBSITE_TERMS_URL} target="_blank" rel="noreferrer">
        {t("meeting_link_terms")}
      </a>
      <a className="underline" href={WEBSITE_PRIVACY_POLICY_URL} target="_blank" rel="noreferrer">
        {t("meeting_link_privacy")}
      </a>
    </div>
  );
}

function bookingCallback() {
  const callback = new URL(window.location.href);
  if (!/^\/book\/[a-z0-9]+(?:-[a-z0-9]+)*\/?$/.test(callback.pathname)) return;
  callback.searchParams.set("overlayCalendar", "true");
  callback.searchParams.delete("overlayCanceled");
  return callback;
}

export function PublicMeetingOverlay({
  enabled,
  signedIn,
  cancelOrFailed,
  onToggle,
  status,
  selection,
}: OverlayProps & { status: ReturnType<typeof usePublicMeetingOverlay> }) {
  const { t } = useLocale();
  const [consent, setConsent] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [connectionFailed, setConnectionFailed] = useState(false);

  async function connect(type: (typeof providers)[number]["type"]) {
    const callback = bookingCallback();
    if (!callback || connecting) return;
    setConnecting(true);
    setConnectionFailed(false);
    const onError = new URL(callback);
    onError.searchParams.delete("overlayCalendar");
    onError.searchParams.set("overlayCanceled", "true");
    const state = JSON.stringify({
      returnTo: callback.href,
      onErrorReturnTo: onError.href,
      fromApp: true,
    });
    try {
      const response = await fetch("/api/integrations/" + type + "/add?" + new URLSearchParams({ state }));
      if (!response.ok) throw new Error();
      const data: { url?: string } = await response.json();
      if (!data.url) throw new Error();
      window.location.assign(data.url);
    } catch {
      setConnectionFailed(true);
      setConnecting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Switch
        id="meeting-link-overlay"
        label={t("overlay_my_calendar")}
        checked={signedIn && enabled}
        onCheckedChange={(next) => {
          if (next && !signedIn) {
            setConsent(true);
            return;
          }
          setConnectionFailed(false);
          onToggle(next);
        }}
      />
      {status.loading && (
        <span role="status" className="text-subtle text-xs">
          {t("loading")}
        </span>
      )}
      {(status.failed || connectionFailed || cancelOrFailed) && (
        <span role="status" className="text-subtle text-xs">
          {t(cancelOrFailed ? "meeting_link_calendar_canceled" : "calendar_connection_fail")}
        </span>
      )}
      {(status.disconnected || status.failed) && (
        <>
          {status.disconnected && (
            <span className="text-subtle text-xs">{t("missing_connected_calendar")}</span>
          )}
          {providers.map((provider) => (
            <Button
              key={provider.type}
              type="button"
              size="sm"
              color="secondary"
              disabled={connecting}
              onClick={() => void connect(provider.type)}>
              {t("meeting_link_connect_calendar", { calendar: provider.label })}
            </Button>
          ))}
        </>
      )}
      <Dialog open={consent} onOpenChange={setConsent}>
        <DialogContent title={t("overlay_my_calendar")} description={t("overlay_my_calendar_toc")}>
          <BookingLegalLinks />
          <DialogFooter>
            <DialogClose>{t("cancel")}</DialogClose>
            <Button
              type="button"
              onClick={() => {
                const callback = bookingCallback();
                if (!callback) return;
                for (const [key, value] of Object.entries(selection)) callback.searchParams.set(key, value);
                const params = new URLSearchParams({ callbackUrl: callback.href });
                window.location.assign("/login?" + params);
              }}>
              {t("continue_with", { appName: APP_NAME })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
