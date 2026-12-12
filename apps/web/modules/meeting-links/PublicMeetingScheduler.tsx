"use client";

import dayjs from "@calcom/dayjs";
import { BookerStoreProvider } from "@calcom/features/bookings/Booker/BookerStoreProvider";
import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import type { MeetingLinkSummary } from "@calcom/features/bookings/lib/meetingLinks";
import { DatePicker } from "@calcom/features/calendars/components/DatePicker";
import { Dialog } from "@calcom/features/components/controlled-dialog";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import useMediaQuery from "@calcom/lib/hooks/useMediaQuery";
import { trpc } from "@calcom/trpc/react/trpc";
import { Button } from "@calcom/ui/components/button";
import { DialogContent } from "@calcom/ui/components/dialog";
import { Icon } from "@calcom/ui/components/icon";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { TimezoneSelect } from "../timezone/components/TimezoneSelect";
import {
  calendarDate,
  dateKey,
  groupSlots,
  MeetingTimeFormat,
  PublicMeetingCalendar,
  utcRange,
  validDate,
  validZone,
} from "./PublicMeetingCalendar";
import type { MeetingDraft } from "./PublicMeetingDetails";
import { PublicMeetingDetails } from "./PublicMeetingDetails";
import { PublicMeetingOverlay, usePublicMeetingOverlay } from "./PublicMeetingOverlay";

const layouts = [
  { id: "month", label: "monthly", icon: "calendar" },
  { id: "week", label: "bookerlayout_week_view", icon: "grid-3x3" },
  { id: "column", label: "bookerlayout_column_view", icon: "columns-3" },
] as const;

type Reschedule = { name: string; email: string; code?: string; uid: string; title: string };
type PickerUpdate = Partial<
  Record<
    | "date"
    | "month"
    | "layout"
    | "duration"
    | "tz"
    | "format"
    | "slot"
    | "overlayCalendar"
    | "overlayCanceled"
    | "error",
    string | null
  >
>;

function writePicker(update: PickerUpdate, replace = false) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(update)) {
    if (value === null) url.searchParams.delete(key);
    else if (value !== undefined) url.searchParams.set(key, value);
  }
  if (url.href === window.location.href) return;
  if (replace) window.history.replaceState(null, "", url);
  else window.history.pushState(null, "", url);
}

export function PublicMeetingScheduler({
  link,
  signedIn = false,
  admin = false,
  reschedule,
  onComplete,
}: {
  link: MeetingLinkSummary;
  signedIn?: boolean;
  admin?: boolean;
  reschedule?: Reschedule;
  onComplete?: () => void;
}) {
  const { t, i18n } = useLocale();
  const params = useSearchParams();
  const desktop = useMediaQuery("(min-width: 768px)");
  const [deviceZone, setDeviceZone] = useState("UTC");
  const [asClient, setAsClient] = useState(admin);
  const [draft, setDraft] = useState<MeetingDraft>({
    name: "",
    email: "",
    title: reschedule?.title ?? "",
    notes: "",
    guests: [],
  });
  const [confirmed, setConfirmed] = useState<{
    uid: string;
    start: string;
    duration: number;
    timeZone: string;
  }>();
  useEffect(() => {
    setDeviceZone(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  }, []);
  const timeZone = validZone(params?.get("tz")) ?? deviceZone;
  const today = dateKey(dayjs().tz(timeZone));
  const currentMonth = today.slice(0, 7);
  const savedDate = validDate(params?.get("date"));
  const requestedMonth = params?.get("month");
  const month =
    requestedMonth && validDate(requestedMonth + "-01") && requestedMonth >= currentMonth
      ? requestedMonth
      : savedDate && savedDate >= today
        ? savedDate.slice(0, 7)
        : currentMonth;
  const monthBegin = month + "-01";
  const monthEnd = dateKey(calendarDate(monthBegin).endOf("month"));
  const requestedDuration = Number(params?.get("duration"));
  const duration = link.durations.includes(requestedDuration) ? requestedDuration : link.defaultDuration;
  const requestedLayout = layouts.find(({ id }) => id === params?.get("layout"))?.id ?? "month";
  const layout = desktop ? requestedLayout : "month";
  const hour24 = params?.get("format") === "24";
  const request = { slug: link.slug, duration, timeZone, rescheduleUid: reschedule?.uid };
  const monthSlots = trpc.viewer.meetingLinks.slots.useQuery(
    { ...request, ...utcRange(monthBegin, monthEnd, timeZone) },
    { retry: false }
  );
  const monthGroups = groupSlots(monthSlots.data, timeZone);
  const availableDays = Object.keys(monthGroups).filter((day) => day >= today && day.startsWith(month));
  const selectedDate =
    savedDate && savedDate >= today && (layout !== "month" || !!monthGroups[savedDate])
      ? savedDate
      : (availableDays[0] ?? (monthBegin < today ? today : monthBegin));
  const focusDate = calendarDate(selectedDate);
  const weekBegin = dateKey(focusDate.subtract((focusDate.day() + 6) % 7, "day"));
  const viewBegin = layout === "week" ? weekBegin : selectedDate;
  const viewEnd = dateKey(calendarDate(viewBegin).add(layout === "column" ? 30 : 6, "day"));
  const viewSlots = trpc.viewer.meetingLinks.slots.useQuery(
    { ...request, ...utcRange(viewBegin, viewEnd, timeZone) },
    { enabled: layout !== "month", retry: false }
  );
  const groups = layout === "month" ? monthGroups : groupSlots(viewSlots.data, timeZone);
  const days =
    layout === "week"
      ? Array.from({ length: 7 }, (_, index) => dateKey(calendarDate(viewBegin).add(index, "day")))
      : layout === "column"
        ? Object.keys(groups)
            .filter((day) => day >= selectedDate)
            .slice(0, 6)
        : [selectedDate];
  const rangeEnd = layout === "month" ? selectedDate : (days.at(-1) ?? viewEnd);
  const overlay = {
    ...utcRange(viewBegin, rangeEnd, timeZone),
    timeZone,
    signedIn,
    enabled: !!params && params.get("overlayCalendar") === "true" && desktop && !reschedule,
    cancelOrFailed: !!params?.has("overlayCanceled") || !!params?.get("error"),
    selection: {
      date: selectedDate,
      duration: String(duration),
      layout,
      tz: timeZone,
      format: hour24 ? "24" : "12",
      month,
    },
    onToggle: (enabled: boolean) =>
      writePicker({
        date: selectedDate,
        month,
        duration: String(duration),
        tz: timeZone,
        format: hour24 ? "24" : "12",
        overlayCalendar: enabled ? "true" : null,
        overlayCanceled: null,
        error: null,
      }),
  };
  const overlayStatus = usePublicMeetingOverlay(overlay);
  const handleComplete = (
    { uid }: { uid: string },
    variables: { start: string; duration: number; timeZone: string }
  ) => {
    writePicker({ slot: null }, true);
    setConfirmed({ uid, start: variables.start, duration: variables.duration, timeZone: variables.timeZone });
    onComplete?.();
  };
  const book = trpc.viewer.meetingLinks.book.useMutation({ onSuccess: handleComplete });
  const bookForClient = trpc.viewer.meetingLinks.bookForClient.useMutation({ onSuccess: handleComplete });
  const mutation = asClient ? bookForClient : book;
  const dayHeading = new Intl.DateTimeFormat(i18n.language, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const dateRange = new Intl.DateTimeFormat(i18n.language, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const summaryDate = new Intl.DateTimeFormat(i18n.language, { dateStyle: "full", timeZone });
  const timeFormatter = new Intl.DateTimeFormat(i18n.language, {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: hour24 ? "h23" : "h12",
    timeZone,
  });
  const formatTime = (time: string | Date) => timeFormatter.format(new Date(time));
  const slot = params?.get("slot");
  const slotDay = slot && Number.isFinite(Date.parse(slot)) ? dateKey(dayjs(slot).tz(timeZone)) : null;
  const slotInView =
    slotDay && (layout === "month" ? slotDay === savedDate : slotDay >= viewBegin && slotDay <= viewEnd);
  const selectedSlot = slotInView ? slot : null;
  const lastQuery = layout === "month" ? monthSlots : viewSlots;
  const availableSlot = !!(
    selectedSlot &&
    slotDay &&
    groups[slotDay]?.some(({ time }) => time === selectedSlot)
  );
  const goBack = () => {
    mutation.reset();
    writePicker({ slot: null }, true);
    void lastQuery.refetch();
  };
  const selectDay = (day: string) => writePicker({ date: day, month: day.slice(0, 7), slot: null });
  const moveWeek = (direction: number) => {
    const date = dateKey(calendarDate(viewBegin).add(direction * 7, "day"));
    selectDay(date < today ? today : date);
  };
  const timeFormat = (
    <MeetingTimeFormat hour24={hour24} onChange={(value) => writePicker({ format: value ? "24" : "12" })} />
  );
  const picker = (
    <BookerStoreProvider>
      <DatePicker
        weekStart={0}
        locale={i18n.language}
        browsingDate={calendarDate(monthBegin)}
        selected={calendarDate(selectedDate)}
        includedDates={availableDays}
        minDate={new Date(today + "T00:00:00")}
        slots={monthGroups}
        autoSelect={false}
        isLoading={monthSlots.isPending}
        isCompact={layout !== "month"}
        onMonthChange={(date) => {
          const next = date.format("YYYY-MM");
          if (next >= currentMonth)
            writePicker({ month: next, date: next === currentMonth ? today : next + "-01", slot: null });
        }}
        onChange={(date, initial) => {
          if (date && !initial && dateKey(date) !== selectedDate && monthGroups[dateKey(date)])
            selectDay(dateKey(date));
        }}
      />
    </BookerStoreProvider>
  );
  const details = (
    <section className="space-y-3">
      <p className="text-subtle text-sm font-medium">{MEETING_LINK_ORGANIZER}</p>
      <h1 className="text-emphasis text-xl font-semibold">{link.title}</h1>
      {link.description && <p className="text-subtle whitespace-pre-wrap text-sm">{link.description}</p>}
      <label className="flex items-center gap-2 text-sm">
        <Icon name="clock" className="size-4" />
        <span className="sr-only">{t("duration")}</span>
        <select
          value={duration}
          className="border-default bg-default rounded-md border px-2 py-1"
          onChange={(event) => writePicker({ duration: event.target.value, date: selectedDate, slot: null })}>
          {link.durations.map((value) => (
            <option key={value} value={value}>
              {t("multiple_duration_mins", { count: value })}
            </option>
          ))}
        </select>
      </label>
      <TimezoneSelect
        variant="default"
        aria-label={t("meeting_link_time_zone")}
        value={timeZone}
        onChange={({ value }) => writePicker({ tz: value, date: selectedDate, slot: null })}
      />
    </section>
  );

  if (confirmed) {
    return (
      <section className="border-subtle bg-default mx-auto max-w-2xl space-y-4 rounded-xl border p-6">
        <p className="text-subtle text-sm">{MEETING_LINK_ORGANIZER}</p>
        <h1 className="text-xl font-semibold">{link.title}</h1>
        <p role="status">{t("meeting_link_booked")}</p>
        <p>{summaryDate.format(new Date(confirmed.start))}</p>
        <p>
          {formatTime(confirmed.start)} –{" "}
          {formatTime(new Date(Date.parse(confirmed.start) + confirmed.duration * 60_000))} ·{" "}
          {confirmed.timeZone}
        </p>
        <Link className="underline" href={"/book/booking/" + confirmed.uid}>
          {t("view")}
        </Link>
      </section>
    );
  }

  const summary = selectedSlot && (
    <section className="space-y-2 text-sm">
      <p className="text-subtle font-medium">{MEETING_LINK_ORGANIZER}</p>
      <p className="text-lg font-semibold">{link.title}</p>
      <p>{summaryDate.format(new Date(selectedSlot))}</p>
      <p>
        {formatTime(selectedSlot)} – {formatTime(new Date(Date.parse(selectedSlot) + duration * 60_000))}
      </p>
      <p>
        {t("multiple_duration_mins", { count: duration })} · {timeZone}
      </p>
    </section>
  );
  const form = selectedSlot && (
    <PublicMeetingDetails
      draft={draft}
      onChange={setDraft}
      onBack={goBack}
      pending={mutation.isPending}
      available={availableSlot}
      error={mutation.isError || (!lastQuery.isPending && !availableSlot)}
      asClient={asClient}
      reschedule={!!reschedule}
      onSubmit={(event) => {
        event.preventDefault();
        if (!availableSlot || mutation.isPending) return;
        mutation.mutate({
          ...request,
          start: selectedSlot,
          name: reschedule?.name ?? draft.name,
          email: reschedule?.email ?? draft.email,
          title: draft.title,
          code: reschedule?.code,
          notes: reschedule ? undefined : draft.notes,
          guests: reschedule ? undefined : draft.guests.map(({ email }) => email),
        });
      }}
      extra={
        admin &&
        !reschedule && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={asClient}
              onChange={(event) => setAsClient(event.target.checked)}
            />
            {t("meeting_link_book_for_client")}
          </label>
        )
      }
    />
  );
  const inlineDetails = desktop && layout === "month" && !!selectedSlot;
  if (inlineDetails) {
    return (
      <div className="border-subtle bg-default mx-auto grid max-w-3xl rounded-xl border md:grid-cols-[2fr_3fr]">
        <div className="border-subtle border-r p-6">{summary}</div>
        <div className="p-6">
          <h2 className="mb-4 text-lg font-semibold">{t("confirm_your_details")}</h2>
          {form}
        </div>
      </div>
    );
  }
  return (
    <>
      <div className="mb-5 hidden flex-wrap items-center justify-end gap-2 md:flex">
        {!reschedule && <PublicMeetingOverlay {...overlay} status={overlayStatus} />}
        {layout !== "month" && timeFormat}
        <div
          role="group"
          aria-label={t("meeting_link_calendar_layout")}
          className="bg-muted inline-flex rounded-lg p-0.5">
          {layouts.map(({ id, label, icon }) => (
            <button
              key={id}
              type="button"
              aria-label={t(label)}
              title={t(label)}
              aria-pressed={layout === id}
              className={layout === id ? "bg-default rounded-md p-2 shadow-sm" : "text-subtle rounded-md p-2"}
              onClick={() => writePicker({ layout: id, date: selectedDate, month, slot: null })}>
              <Icon name={icon} className="size-4" />
            </button>
          ))}
        </div>
      </div>
      <div
        className={
          layout === "month"
            ? "border-subtle bg-default grid rounded-xl border md:grid-cols-[minmax(11rem,1fr)_minmax(17rem,1.6fr)_minmax(10rem,1fr)]"
            : "border-subtle bg-default grid rounded-xl border md:grid-cols-[minmax(14rem,1fr)_minmax(0,3fr)]"
        }>
        <div className="border-subtle space-y-8 p-5 md:border-r">
          {details}
          {layout !== "month" && picker}
        </div>
        {layout === "month" && (
          <div className="border-subtle border-t p-5 md:border-r md:border-t-0">{picker}</div>
        )}
        <section className="border-subtle min-w-0 border-t p-4 md:border-t-0">
          <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold" aria-live="polite">
              {layout === "month"
                ? dayHeading.format(calendarDate(selectedDate).toDate())
                : dateRange.formatRange(
                    calendarDate(days[0] ?? viewBegin).toDate(),
                    calendarDate(rangeEnd).toDate()
                  )}
            </h2>
            {layout === "month" ? (
              timeFormat
            ) : (
              <div className="flex items-center gap-1">
                {selectedDate !== today && (
                  <Button type="button" color="minimal" size="sm" onClick={() => selectDay(today)}>
                    {t("today")}
                  </Button>
                )}
                <Button
                  type="button"
                  color="minimal"
                  variant="icon"
                  StartIcon="chevron-left"
                  aria-label={t("view_previous_week")}
                  disabled={dateKey(calendarDate(viewBegin).add(6, "day")) <= today}
                  onClick={() => moveWeek(-1)}
                />
                <Button
                  type="button"
                  color="minimal"
                  variant="icon"
                  StartIcon="chevron-right"
                  aria-label={t("view_next_week")}
                  onClick={() => moveWeek(1)}
                />
              </div>
            )}
          </header>
          {lastQuery.isPending && (
            <p role="status" className="text-subtle text-sm">
              {t("loading")}
            </p>
          )}
          {lastQuery.isError && (
            <p role="alert" className="text-subtle text-sm">
              {t("meeting_link_slots_failed")}
            </p>
          )}
          {lastQuery.isSuccess && !days.some((day) => groups[day]?.length) && (
            <p role="status" className="text-subtle text-sm">
              {t("meeting_link_no_times")}
            </p>
          )}
          <PublicMeetingCalendar
            days={days}
            groups={groups}
            timeZone={timeZone}
            duration={duration}
            weekly={layout === "week"}
            hour24={hour24}
            formatTime={formatTime}
            t={t}
            language={i18n.language}
            conflicts={overlayStatus.conflicts}
            onSelect={(time) => {
              writePicker({
                date: selectedDate,
                month,
                duration: String(duration),
                tz: timeZone,
                slot: time,
              });
            }}
          />
        </section>
      </div>
      <Dialog
        open={!!selectedSlot}
        onOpenChange={(open) => {
          if (!open && !mutation.isPending) goBack();
        }}>
        <DialogContent title={t("confirm_your_details")} enableOverflow>
          <div className="border-subtle mb-4 border-b pb-4">{summary}</div>
          {form}
        </DialogContent>
      </Dialog>
    </>
  );
}
