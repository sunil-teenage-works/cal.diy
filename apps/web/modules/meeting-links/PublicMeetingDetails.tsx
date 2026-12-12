import { useLocale } from "@calcom/lib/hooks/useLocale";
import { Button } from "@calcom/ui/components/button";
import type { FormEvent, ReactNode } from "react";
import { useRef } from "react";
import { BookingLegalLinks } from "./PublicMeetingOverlay";

export type MeetingDraft = {
  name: string;
  email: string;
  title: string;
  notes: string;
  guests: { id: number; email: string }[];
};

const inputClass = "border-default bg-default w-full rounded-lg border px-3 py-2 text-sm shadow-sm";

export function PublicMeetingDetails({
  draft,
  onChange,
  onBack,
  onSubmit,
  pending,
  available,
  error,
  asClient,
  reschedule,
  extra,
}: {
  draft: MeetingDraft;
  onChange: (draft: MeetingDraft) => void;
  onBack: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  pending: boolean;
  available: boolean;
  error: boolean;
  asClient: boolean;
  reschedule: boolean;
  extra?: ReactNode;
}) {
  const { t } = useLocale();
  const nextGuestId = useRef(Math.max(0, ...draft.guests.map(({ id }) => id)) + 1);
  function setField(field: "name" | "email" | "title" | "notes", value: string) {
    onChange({ ...draft, [field]: value });
  }
  function addGuest() {
    onChange({ ...draft, guests: [...draft.guests, { id: nextGuestId.current++, email: "" }] });
  }
  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {extra}
      {!reschedule && (
        <>
          <label className="grid gap-1.5 text-sm font-medium">
            {t(asClient ? "meeting_link_client_name" : "your_name")} *
            <input
              className={inputClass}
              value={draft.name}
              onChange={(event) => setField("name", event.target.value)}
              autoComplete={asClient ? "off" : "name"}
              required
              maxLength={120}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t(asClient ? "meeting_link_client_email" : "email_address")} *
            <input
              className={inputClass}
              type="email"
              value={draft.email}
              onChange={(event) => setField("email", event.target.value)}
              autoComplete={asClient ? "off" : "email"}
              required
              maxLength={254}
            />
          </label>
        </>
      )}
      <label className="grid gap-1.5 text-sm font-medium">
        {t("meeting_link_topic")}
        <input
          className={inputClass}
          value={draft.title}
          onChange={(event) => setField("title", event.target.value)}
          maxLength={120}
        />
      </label>
      {!reschedule && (
        <>
          <label className="grid gap-1.5 text-sm font-medium">
            {t("additional_notes")}
            <textarea
              className={inputClass}
              rows={3}
              value={draft.notes}
              onChange={(event) => setField("notes", event.target.value)}
              maxLength={2000}
              placeholder={t("share_additional_notes")}
            />
          </label>
          {draft.guests.map((guest) => (
            <div key={guest.id} className="flex items-end gap-2">
              <label className="grid flex-1 gap-1.5 text-sm font-medium">
                {t("guest_email")}
                <input
                  className={inputClass}
                  type="email"
                  value={guest.email}
                  required
                  maxLength={254}
                  onChange={(event) =>
                    onChange({
                      ...draft,
                      guests: draft.guests.map((row) =>
                        row.id === guest.id ? { ...row, email: event.target.value } : row
                      ),
                    })
                  }
                />
              </label>
              <Button
                type="button"
                color="minimal"
                variant="icon"
                StartIcon="x"
                aria-label={t("meeting_link_remove_guest")}
                onClick={() =>
                  onChange({ ...draft, guests: draft.guests.filter(({ id }) => id !== guest.id) })
                }
              />
            </div>
          ))}
          {draft.guests.length < 10 && (
            <Button type="button" color="minimal" StartIcon="user-plus" className="w-fit" onClick={addGuest}>
              {t(draft.guests.length ? "add_another" : "additional_guests")}
            </Button>
          )}
        </>
      )}
      <BookingLegalLinks />
      {error && (
        <p role="alert" className="text-sm">
          {t("meeting_link_booking_failed")}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" color="minimal" disabled={pending} onClick={onBack}>
          {t("back")}
        </Button>
        <Button type="submit" loading={pending} disabled={!available}>
          {t("confirm")}
        </Button>
      </div>
    </form>
  );
}
