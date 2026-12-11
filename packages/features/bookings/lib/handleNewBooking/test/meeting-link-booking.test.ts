import prisma from "@calcom/testing/lib/__mocks__/prisma";
import {
  createBookingScenario,
  getOrganizer,
  getScenarioData,
  TestData,
} from "@calcom/testing/lib/bookingScenario/bookingScenario";
import { getMockRequestDataForBooking } from "@calcom/testing/lib/bookingScenario/getMockRequestDataForBooking";
import { setupAndTeardown } from "@calcom/testing/lib/bookingScenario/setupAndTeardown";
import { describe, expect, it } from "vitest";

describe("Meeting Link booking pipeline", () => {
  setupAndTeardown();

  it("persists the source and protects a shared host from overlapping meetings", async () => {
    const { getRegularBookingService } = await import(
      "@calcom/features/bookings/di/RegularBookingService.container"
    );
    const { loadMeetingLinkSchedule } = await import("@calcom/features/bookings/lib/meetingLinks");
    const organizer = getOrganizer({
      id: 101,
      name: "Organizer",
      email: "organizer@example.com",
      schedules: [TestData.schedules.IstWorkHours],
    });
    const cohost = getOrganizer({
      id: 102,
      name: "Co-host",
      email: "co-host@example.com",
      username: "co-host",
      schedules: [TestData.schedules.IstWorkHours],
    });
    await createBookingScenario(getScenarioData({ users: [organizer, cohost], eventTypes: [] }));
    const link = await prisma.meetingLink.create({
      data: {
        slug: "integration",
        title: "Integration",
        description: "",
        defaultDuration: 15,
        durations: [15, 30, 45],
        published: true,
        hosts: { create: [{ userId: organizer.id }, { userId: cohost.id }] },
      },
      select: { id: true, slug: true },
    });
    const schedule = await loadMeetingLinkSchedule({ slug: link.slug });
    const bookingData = getMockRequestDataForBooking({
      data: {
        eventTypeId: 0,
        eventTypeSlug: link.slug,
        responses: { email: "client@example.com", name: "Client" },
      },
    });
    const service = getRegularBookingService();
    const booking = await service.bookMeetingLink({
      meetingLink: { ...schedule, title: "Review the API" },
      bookingData,
    });
    const stored = await prisma.booking.findUniqueOrThrow({
      where: { uid: booking.uid },
      select: {
        title: true,
        meetingLinkId: true,
        eventTypeId: true,
        userId: true,
        attendees: { select: { email: true } },
      },
    });
    expect(stored).toMatchObject({
      title: "Review the API",
      meetingLinkId: link.id,
      eventTypeId: null,
      userId: organizer.id,
    });
    expect(stored.attendees.map(({ email }) => email)).toEqual(
      expect.arrayContaining(["client@example.com", cohost.email])
    );

    const overlappingLink = await prisma.meetingLink.create({
      data: {
        slug: "follow-up",
        title: "Follow-up",
        description: "",
        defaultDuration: 30,
        durations: [30],
        published: true,
        hosts: { create: [{ userId: cohost.id }] },
      },
      select: { slug: true },
    });
    const overlappingSchedule = await loadMeetingLinkSchedule({ slug: overlappingLink.slug });
    await expect(
      service.bookMeetingLink({
        meetingLink: { ...overlappingSchedule, title: "Follow-up" },
        bookingData: {
          ...bookingData,
          eventTypeSlug: overlappingLink.slug,
          responses: { email: "second-client@example.com", name: "Second client" },
        },
      })
    ).rejects.toThrow();
    expect(await prisma.booking.count()).toBe(1);
  });
});
