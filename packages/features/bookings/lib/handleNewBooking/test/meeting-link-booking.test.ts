import prisma from "@calcom/testing/lib/__mocks__/prisma";
import {
  createBookingScenario,
  getOrganizer,
  getScenarioData,
  TestData,
} from "@calcom/testing/lib/bookingScenario/bookingScenario";
import { getMockRequestDataForBooking } from "@calcom/testing/lib/bookingScenario/getMockRequestDataForBooking";
import { setupAndTeardown } from "@calcom/testing/lib/bookingScenario/setupAndTeardown";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("Meeting Link booking pipeline", () => {
  setupAndTeardown();
  afterEach(() => vi.unstubAllEnvs());

  it("creates a managed Jitsi room and invites a busy co-host", async () => {
    vi.stubEnv("JITSI_URL", "https://meet.example.test");
    vi.stubEnv("JITSI_APP_ID", "test-app");
    vi.stubEnv("JITSI_JWT_SECRET", "test-secret");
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
        createdById: organizer.id,
        hosts: { create: [{ userId: organizer.id }, { userId: cohost.id }] },
      },
      select: { id: true, slug: true },
    });
    const schedule = await loadMeetingLinkSchedule({ slug: link.slug });
    expect(schedule.eventType.users.map(({ id }) => id)).toEqual([organizer.id]);
    const bookingData = getMockRequestDataForBooking({
      data: {
        eventTypeId: 0,
        eventTypeSlug: link.slug,
        responses: {
          email: "client@example.com",
          name: "Client",
          notes: "Please review the agenda.",
          guests: ["guest@example.com"],
        },
      },
    });
    await prisma.booking.create({
      data: {
        uid: "existing-cohost-meeting",
        title: "Existing co-host meeting",
        userId: cohost.id,
        userPrimaryEmail: cohost.email,
        startTime: new Date(bookingData.start),
        endTime: new Date(bookingData.end),
      },
      select: { id: true },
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
        description: true,
        meetingLinkId: true,
        eventTypeId: true,
        userId: true,
        location: true,
        metadata: true,
        attendees: { select: { email: true } },
        references: {
          select: { type: true, uid: true, meetingUrl: true },
          where: { type: { endsWith: "_video" } },
        },
      },
    });
    expect(stored).toMatchObject({
      title: "Review the API",
      description: "Please review the agenda.",
      meetingLinkId: link.id,
      eventTypeId: null,
      userId: organizer.id,
      location: "integrations:jitsi",
    });
    expect(stored.references).toHaveLength(1);
    expect(stored.references[0]).toMatchObject({
      type: "jitsi_video",
      uid: expect.stringMatching(/^[0-9a-f-]{36}$/),
      meetingUrl: expect.stringContaining(`/video/jitsi/${stored.references[0].uid}`),
    });
    expect(stored.metadata).toMatchObject({ videoCallUrl: stored.references[0].meetingUrl });
    expect(stored.attendees.map(({ email }) => email)).toEqual(
      expect.arrayContaining(["client@example.com", "guest@example.com", cohost.email])
    );

    const overlappingLink = await prisma.meetingLink.create({
      data: {
        slug: "follow-up",
        title: "Follow-up",
        description: "",
        defaultDuration: 30,
        durations: [30],
        published: true,
        createdById: organizer.id,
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
    expect(await prisma.booking.count()).toBe(2);
  });
});
