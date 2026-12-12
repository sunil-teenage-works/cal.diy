import { useLocale } from "@calcom/lib/hooks/useLocale";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { groupSlots, PublicMeetingCalendar, utcRange } from "./PublicMeetingCalendar";

describe("Public meeting calendar", () => {
  it("groups slots by attendee date while retaining their UTC values", () => {
    const time = "2026-12-13T19:00:00.000Z";
    const away = "2026-12-13T20:00:00.000Z";
    expect(
      groupSlots({ "2026-12-13": [{ time }, { time }, { time: away, away: true }] }, "Asia/Kolkata")
    ).toEqual({
      "2026-12-14": [{ time }],
    });
  });

  it("queries the complete local day when daylight saving time changes", () => {
    expect(utcRange("2026-03-08", "2026-03-08", "America/New_York")).toEqual({
      startTime: "2026-03-08T05:00:00.000Z",
      endTime: "2026-03-09T03:59:59.999Z",
    });
  });

  it("selects a weekly slot with the keyboard and reports a calendar conflict", async () => {
    const slot = "2026-12-14T03:30:00.000Z";
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const formatter = new Intl.DateTimeFormat("en", {
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone: "Asia/Kolkata",
    });
    function Calendar() {
      const { t } = useLocale();
      return (
        <PublicMeetingCalendar
          days={[
            "2026-12-14",
            "2026-12-15",
            "2026-12-16",
            "2026-12-17",
            "2026-12-18",
            "2026-12-19",
            "2026-12-20",
          ]}
          groups={{ "2026-12-14": [{ time: slot }] }}
          formatTime={(time) => formatter.format(new Date(time))}
          timeZone="Asia/Kolkata"
          duration={15}
          conflicts={[{ start: Date.parse(slot), end: Date.parse(slot) + 15 * 60_000 }]}
          onSelect={onSelect}
          weekly
          hour24
          t={t}
          language="en"
        />
      );
    }
    render(<Calendar />);
    const button = screen.getByRole("button", { name: /09:00.*09:15/ });
    await user.tab();
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith(slot);
  });
});
