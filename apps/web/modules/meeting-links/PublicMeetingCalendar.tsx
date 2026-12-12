import dayjs from "@calcom/dayjs";
import { useLocale } from "@calcom/lib/hooks/useLocale";
import { Icon } from "@calcom/ui/components/icon";
import { useEffect, useRef, useState } from "react";

export type SlotGroups = Record<string, { time: string; away?: boolean }[]>;
export type Conflicts = { start: number; end: number }[];

export const calendarDate = (date: string) => dayjs.utc(date);
export const dateKey = (date: ReturnType<typeof dayjs>) => date.format("YYYY-MM-DD");

export function validZone(zone: string | null | undefined) {
  if (!zone) return;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return;
  }
}

export function validDate(date: string | null | undefined) {
  return date && /^\d{4}-\d{2}-\d{2}$/.test(date) && dateKey(calendarDate(date)) === date ? date : undefined;
}

export function utcRange(first: string, last: string, timeZone: string) {
  const followingDay = dateKey(calendarDate(last).add(1, "day"));
  return {
    startTime: dayjs.tz(first, timeZone).toISOString(),
    endTime: dayjs.tz(followingDay, timeZone).subtract(1, "millisecond").toISOString(),
  };
}

export function groupSlots(slots: SlotGroups | undefined, timeZone: string) {
  const groups: SlotGroups = {};
  const times = Array.from(
    new Set(
      Object.values(slots ?? {}).flatMap((entries) =>
        entries.filter(({ away }) => !away).map(({ time }) => time)
      )
    )
  );
  for (const time of times.sort((a, b) => Date.parse(a) - Date.parse(b))) {
    const key = dateKey(dayjs(time).tz(timeZone));
    (groups[key] ??= []).push({ time });
  }
  return groups;
}

export function MeetingTimeFormat({
  hour24,
  onChange,
}: {
  hour24: boolean;
  onChange: (hour24: boolean) => void;
}) {
  const { t } = useLocale();
  return (
    <div
      role="group"
      aria-label={t("time_format")}
      className="bg-muted inline-flex shrink-0 rounded-lg p-0.5">
      {[false, true].map((value) => (
        <button
          type="button"
          key={String(value)}
          aria-pressed={hour24 === value}
          className={
            hour24 === value
              ? "bg-default rounded-md px-2 py-1 text-sm shadow-sm"
              : "text-subtle rounded-md px-2 py-1 text-sm"
          }
          onClick={() => onChange(value)}>
          {value ? "24h" : "12h"}
        </button>
      ))}
    </div>
  );
}

export function PublicMeetingCalendar({
  days,
  groups,
  formatTime,
  timeZone,
  duration,
  conflicts,
  onSelect,
  weekly,
  hour24,
  t,
  language,
}: {
  days: string[];
  groups: SlotGroups;
  formatTime: (time: string | Date) => string;
  timeZone: string;
  duration: number;
  conflicts: Conflicts;
  onSelect: (time: string) => void;
  weekly: boolean;
  hour24: boolean;
  t: ReturnType<typeof useLocale>["t"];
  language: string;
}) {
  const [now, setNow] = useState(() => new Date());
  const body = useRef<HTMLDivElement>(null);
  const dayHeading = new Intl.DateTimeFormat(language, { weekday: "short", day: "numeric", timeZone: "UTC" });
  const label = new Intl.DateTimeFormat(language, {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
  const clock = (time: string | Date) => {
    const local = dayjs(time).tz(timeZone);
    return local.hour() * 60 + local.minute();
  };
  const getConflicts = (time: string) => {
    const start = Date.parse(time);
    return conflicts.filter((busy) => busy.start < start + duration * 60_000 && busy.end > start);
  };
  const firstSlot = days.flatMap((day) => groups[day] ?? []).at(0)?.time;
  const scrollHour = firstSlot ? Math.max(0, Math.floor(clock(firstSlot) / 60) - 1) : 7;

  useEffect(() => {
    if (!weekly) return;
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, [weekly]);

  useEffect(() => {
    if (weekly && body.current) body.current.scrollTop = scrollHour * 64;
  }, [weekly, scrollHour]);

  const slotButton = (time: string, day: string, remaining = duration) => {
    const busy = getConflicts(time);
    const text = formatTime(time);
    const busyLabel = busy.length
      ? [
          t("meeting_link_calendar_busy"),
          ...busy.map(({ start, end }) => formatTime(new Date(start)) + " – " + formatTime(new Date(end))),
        ].join(", ")
      : "";
    return (
      <button
        type="button"
        key={time}
        aria-label={[label.format(calendarDate(day).toDate()), text, busyLabel].filter(Boolean).join(", ")}
        title={busyLabel ? [text, busyLabel].join(" · ") : text}
        onClick={() => onSelect(time)}
        style={weekly ? { top: (clock(time) / 60) * 64, height: (remaining / 60) * 64 } : undefined}
        className={
          weekly
            ? "group border-subtle bg-default hover:bg-emphasis focus-visible:bg-emphasis text-emphasis hover:text-inverted focus-visible:text-inverted absolute inset-x-px z-10 overflow-hidden rounded border px-1 text-left text-xs leading-none"
            : "border-default bg-default hover:bg-muted focus-visible:bg-muted relative w-full rounded-lg border px-6 py-2 text-sm font-medium shadow-sm"
        }>
        <span
          className={
            weekly && !busyLabel
              ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
              : undefined
          }>
          {text}
        </span>
        {busyLabel && (
          <Icon name="calendar-x-2" className="absolute right-1.5 top-1/2 size-3.5 -translate-y-1/2" />
        )}
      </button>
    );
  };

  if (!weekly) {
    return (
      <div className="flex max-h-[32rem] gap-3 overflow-auto p-1">
        {days.map((day) => (
          <section
            key={day}
            className="min-w-24 flex-1 space-y-2"
            aria-label={label.format(calendarDate(day).toDate())}>
            {days.length > 1 && (
              <h3 className="bg-default text-subtle sticky top-0 z-10 py-1 text-center text-xs font-semibold uppercase">
                {dayHeading.format(calendarDate(day).toDate())}
              </h3>
            )}
            {groups[day]?.map(({ time }) => slotButton(time, day))}
          </section>
        ))}
      </div>
    );
  }

  const today = dateKey(dayjs(now).tz(timeZone));
  const hours = Array.from({ length: 24 }, (_, hour) => hour);
  const axisTime = new Intl.DateTimeFormat(language, {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: hour24 ? "h23" : "h12",
    timeZone: "UTC",
  });
  const columns = { gridTemplateColumns: "4rem repeat(7, minmax(4.5rem, 1fr))" };
  return (
    <div ref={body} className="border-subtle max-h-[38rem] overflow-auto border-t">
      <div className="bg-default border-subtle sticky top-0 z-30 grid min-w-fit border-b" style={columns}>
        <div />
        {days.map((day) => (
          <h3 key={day} className="text-subtle py-3 text-center text-xs font-semibold uppercase">
            {dayHeading.format(calendarDate(day).toDate())}
          </h3>
        ))}
      </div>
      <div className="grid min-w-fit" style={columns}>
        <div className="text-subtle pr-2 text-right text-xs">
          {hours.map((hour) => (
            <div key={hour} className="h-16 pt-1">
              {axisTime.format(new Date(Date.UTC(2020, 0, 1, hour)))}
            </div>
          ))}
        </div>
        {days.map((day) => (
          <div key={day} className="border-subtle relative border-l">
            {hours.map((hour) => (
              <div key={hour} className="border-subtle bg-muted h-16 border-b" />
            ))}
            {groups[day]?.map(({ time }, index, entries) => {
              const next = entries[index + 1]?.time;
              const spacing = next ? clock(next) - clock(time) : duration;
              return slotButton(time, day, Math.min(duration, spacing > 0 ? spacing : duration));
            })}
            {day === today && (
              <div
                aria-hidden
                className="bg-emphasis pointer-events-none absolute inset-x-0 z-20 h-px"
                style={{ top: (clock(now) / 60) * 64 }}>
                <span className="bg-emphasis text-inverted absolute right-0 -translate-y-1/2 px-1 text-xs">
                  {formatTime(now)}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
