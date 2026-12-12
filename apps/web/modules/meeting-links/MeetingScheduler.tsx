"use client";

import type { MeetingLinkSummary } from "@calcom/features/bookings/lib/meetingLinks";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import type { RouterOutputs } from "@calcom/trpc/react";
import { trpc } from "@calcom/trpc/react";
import { Button } from "@calcom/ui/components/button";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { PublicMeetingScheduler } from "./PublicMeetingScheduler";

type VisitorBooking = RouterOutputs["viewer"]["meetingLinks"]["myBookings"][number];
type Reschedule = { name: string; email: string; code?: string; uid: string; title: string };

export function MeetingScheduler({
  link,
  admin,
  reschedule,
  onComplete,
}: {
  link: MeetingLinkSummary;
  admin?: boolean;
  reschedule?: Reschedule;
  onComplete?: () => void;
}) {
  const { t, i18n } = useLocale();
  const [timeZone, setTimeZone] = useState("UTC");
  useEffect(() => {
    setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);
  const [day, setDay] = useState("");
  const [duration, setDuration] = useState(link.defaultDuration);
  const [slot, setSlot] = useState("");
  const startTime = day ? new Date(`${day}T00:00:00`).toISOString() : "";
  const endTime = day ? new Date(`${day}T23:59:59.999`).toISOString() : "";
  const [asClient, setAsClient] = useState(!!admin);
  const query = trpc.viewer.meetingLinks.slots.useQuery(
    { slug: link.slug, duration, startTime, endTime, timeZone, rescheduleUid: reschedule?.uid },
    { enabled: !!day, retry: false }
  );
  const storeBooking = trpc.viewer.meetingLinks.book.useMutation({ onSuccess: onComplete });
  const storeForClient = trpc.viewer.meetingLinks.bookForClient.useMutation({ onSuccess: onComplete });
  const mutation = asClient ? storeForClient : storeBooking;
  const localDate = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  });
  const formatDay = (date: Date) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(date);
  const times = Object.values(query.data ?? {}).flat();

  if (mutation.isSuccess) return <p role="status">{t("meeting_link_booked")}</p>;

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        mutation.mutate({
          slug: link.slug,
          duration,
          timeZone,
          start: slot,
          name: reschedule?.name ?? String(data.get("name") ?? ""),
          email: reschedule?.email ?? String(data.get("email") ?? ""),
          title: String(data.get("title") ?? ""),
          rescheduleUid: reschedule?.uid,
          code: reschedule?.code,
        });
      }}>
      {admin && !reschedule && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={asClient} onChange={(event) => setAsClient(event.target.checked)} />
          {t("meeting_link_book_for_client")}
        </label>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">
          {t("duration")}
          <select
            className="border-default bg-default rounded-md border p-2"
            value={duration}
            onChange={(event) => {
              setDuration(Number(event.target.value));
              setSlot("");
            }}>
            {link.durations.map((value) => (
              <option key={value} value={value}>
                {t("multiple_duration_mins", { count: value })}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t("date")}
          <input
            className="border-default bg-default rounded-md border p-2"
            type="date"
            required
            min={formatDay(new Date())}
            value={day}
            onChange={(event) => {
              setDay(event.target.value);
              setSlot("");
            }}
          />
        </label>
      </div>
      <p className="text-subtle text-sm">{timeZone}</p>
      {day && (
        <label className="grid gap-1">
          {t("meeting_link_available_time")}
          <select
            className="border-default bg-default rounded-md border p-2"
            required
            value={slot}
            disabled={!times.length || query.isFetching}
            onChange={(event) => setSlot(event.target.value)}>
            <option value="">
              {t(
                query.isFetching
                  ? "loading"
                  : times.length
                    ? "meeting_link_choose_time"
                    : "meeting_link_no_times"
              )}
            </option>
            {times.map(({ time }) => (
              <option key={time} value={time}>
                {localDate.format(new Date(time))}
              </option>
            ))}
          </select>
        </label>
      )}
      {query.isError && <p role="alert">{t("meeting_link_slots_failed")}</p>}
      {!reschedule && (
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1">
            {t(asClient ? "meeting_link_client_name" : "your_name")}
            <input
              className="border-default bg-default rounded-md border p-2"
              name="name"
              autoComplete={asClient ? "off" : "name"}
              required
              maxLength={120}
            />
          </label>
          <label className="grid gap-1">
            {t(asClient ? "meeting_link_client_email" : "email_address")}
            <input
              className="border-default bg-default rounded-md border p-2"
              type="email"
              name="email"
              autoComplete={asClient ? "off" : "email"}
              required
              maxLength={254}
            />
          </label>
        </div>
      )}
      <label className="grid gap-1">
        {t("meeting_link_topic")}
        <input
          className="border-default bg-default rounded-md border p-2"
          name="title"
          maxLength={120}
          defaultValue={reschedule?.title}
          placeholder={link.title}
        />
      </label>
      {mutation.isError && <p role="alert">{t("meeting_link_booking_failed")}</p>}
      <div>
        <Button type="submit" loading={mutation.isPending} disabled={!slot || query.isFetching}>
          {t(reschedule ? "reschedule" : "meeting_link_confirm")}
        </Button>
      </div>
    </form>
  );
}

export function VisitorBookings() {
  const { t, i18n } = useLocale();
  const requestedReschedule = useSearchParams()?.get("reschedule");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [rows, setRows] = useState<VisitorBooking[]>([]);
  const [selected, setSelected] = useState<VisitorBooking>();
  const [pageSize, setPageSize] = useState(0);
  const send = trpc.viewer.auth.sendVerifyEmailCode.useMutation();
  const bookings = trpc.viewer.meetingLinks.myBookings.useMutation({
    onSuccess(data, request) {
      setRows((current) => (request.cursor ? [...current, ...data] : data));
      setPageSize(data.length);
      if (requestedReschedule) {
        const target = data.find(
          (booking) =>
            booking.uid === requestedReschedule &&
            booking.canReschedule &&
            booking.status === "ACCEPTED" &&
            new Date(booking.startTime) > new Date()
        );
        if (target) setSelected(target);
      }
    },
  });
  const displayTime = new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium", timeStyle: "short" });

  if (selected?.meetingLink)
    return (
      <section className="grid gap-4">
        <button type="button" className="w-fit underline" onClick={() => setSelected(undefined)}>
          {t("back")}
        </button>
        <h2 className="font-semibold">{selected.meetingLink.title}</h2>
        <PublicMeetingScheduler
          link={selected.meetingLink}
          reschedule={{
            uid: selected.uid,
            email,
            code,
            name: selected.attendees[0]?.name ?? "",
            title: selected.title,
          }}
          onComplete={() => {
            bookings.mutate({ email, code });
          }}
        />
      </section>
    );

  return (
    <div className="grid gap-6">
      <p>{t("meeting_link_bookings_verify")}</p>
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          send.mutate({ email: email.trim().toLowerCase(), language: i18n.language, isVerifyingEmail: true });
        }}>
        <label className="grid gap-1">
          {t("email_address")}
          <input
            type="email"
            required
            autoComplete="email"
            maxLength={254}
            className="border-default bg-default rounded-md border p-2"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setCode("");
              setRows([]);
              send.reset();
              bookings.reset();
            }}
          />
        </label>
        <div>
          <Button type="submit" loading={send.isPending}>
            {t("meeting_link_send_code")}
          </Button>
        </div>
      </form>
      {send.isError && <p role="alert">{t("something_went_wrong")}</p>}
      {send.isSuccess && (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            bookings.mutate({ email, code });
          }}>
          <label className="grid gap-1">
            {t("meeting_link_code")}
            <input
              required
              pattern="[0-9]{6}"
              maxLength={6}
              inputMode="numeric"
              autoComplete="one-time-code"
              className="border-default bg-default rounded-md border p-2"
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          <div>
            <Button type="submit" loading={bookings.isPending}>
              {t("meeting_link_show_bookings")}
            </Button>
          </div>
        </form>
      )}
      {bookings.isError && <p role="alert">{t("meeting_link_code_failed")}</p>}
      {bookings.isSuccess && !rows.length && <p>{t("meeting_link_no_bookings")}</p>}
      <ul className="space-y-3">
        {rows.map((booking) => (
          <li key={booking.uid} className="border-default rounded-md border p-4">
            <p className="font-medium">{booking.title}</p>
            {booking.meetingLink && <p>{booking.meetingLink.title}</p>}
            <p className="text-subtle text-sm">{displayTime.format(new Date(booking.startTime))}</p>
            <p className="text-subtle text-sm">{t(booking.status.toLowerCase())}</p>
            <div className="mt-3 flex gap-4 text-sm">
              <Link className="underline" href={`/book/booking/${booking.uid}`}>
                {t("view")}
              </Link>
              {booking.canReschedule &&
                booking.status === "ACCEPTED" &&
                new Date(booking.startTime) > new Date() && (
                  <button type="button" className="underline" onClick={() => setSelected(booking)}>
                    {t("reschedule")}
                  </button>
                )}
            </div>
          </li>
        ))}
      </ul>
      {pageSize === 25 && (
        <div>
          <Button
            color="secondary"
            loading={bookings.isPending}
            onClick={() => bookings.mutate({ email, code, cursor: rows.at(-1)?.id })}>
            {t("meeting_link_load_more")}
          </Button>
        </div>
      )}
    </div>
  );
}
