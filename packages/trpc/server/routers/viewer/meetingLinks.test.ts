import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createContext } from "../../createContext";
import { meetingLinksRouter } from "./meetingLinks";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  create: vi.fn(),
  count: vi.fn(),
  findBookings: vi.fn(),
  findBooking: vi.fn(),
  book: vi.fn(),
  load: vi.fn(),
  verify: vi.fn(),
  overlay: vi.fn(),
}));

vi.mock("@calcom/features/auth/lib/userFromSessionUtils", () => ({ getUserSession: mocks.session }));
vi.mock("@calcom/features/auth/lib/getLocale", () => ({ getLocale: () => "en" }));
vi.mock("@calcom/features/auth/lib/verifyCodeUnAuthenticated", () => ({
  verifyCodeUnAuthenticated: mocks.verify,
}));
vi.mock("@calcom/features/bookings/di/RegularBookingService.container", () => ({
  getRegularBookingService: () => ({ bookMeetingLink: mocks.book }),
}));
vi.mock("@calcom/features/bookings/lib/meetingLinks", () => ({
  loadMeetingLinkSchedule: mocks.load,
  meetingLinkSelect: {},
}));
vi.mock("@calcom/features/di/containers/AvailableSlots", () => ({ getAvailableSlotsService: vi.fn() }));
vi.mock("@calcom/lib/checkRateLimitAndThrowError", () => ({ checkRateLimitAndThrowError: vi.fn() }));
vi.mock("./availability/calendarOverlay.handler", () => ({ calendarOverlayHandler: mocks.overlay }));
vi.mock("@calcom/prisma", () => ({
  prisma: {
    meetingLink: { create: mocks.create },
    user: { count: mocks.count },
    booking: { findMany: mocks.findBookings, findFirst: mocks.findBooking },
  },
  readonlyPrisma: {},
}));

async function caller() {
  const req = Object.assign(new IncomingMessage(new Socket()), { method: "POST", cookies: {} });
  return meetingLinksRouter.createCaller(await createContext({ req, res: new ServerResponse(req) }));
}

const draft = {
  title: "Data partnership",
  slug: "data-partnership",
  description: "Discuss a partnership",
  defaultDuration: 15,
  durations: [45, 15, 15],
  hostIds: [8, 12, 8],
  published: true,
};
const makeBooking = () => ({
  slug: draft.slug,
  title: "Dataset coverage",
  email: " Client@Example.com ",
  name: "Client",
  timeZone: "UTC",
  start: new Date(Date.now() + 86_400_000).toISOString(),
  duration: 45,
});

describe("Meeting Links", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv("CALENDSO_ENCRYPTION_KEY", "test-key");
    mocks.session.mockResolvedValue({ session: {}, user: { id: 4, role: "ADMIN" } });
    mocks.count.mockResolvedValue(2);
    mocks.create.mockResolvedValue({ id: 15 });
    mocks.load.mockResolvedValue({
      id: 15,
      eventType: { title: draft.title, metadata: { multipleDuration: [15, 45] } },
    });
    mocks.book.mockResolvedValue({ uid: "new-booking" });
    mocks.verify.mockResolvedValue(true);
    mocks.findBookings.mockResolvedValue([]);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("only permits admins to publish or book on a client's behalf", async () => {
    mocks.session.mockResolvedValue({ session: {}, user: { id: 4, role: "USER" } });
    const api = await caller();
    await expect(api.save(draft)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(api.bookForClient(makeBooking())).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.book).not.toHaveBeenCalled();
  });

  it("stores admin-defined links, rejects a missing default duration, and deduplicates hosts", async () => {
    const api = await caller();
    await expect(api.save({ ...draft, defaultDuration: 25 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.save(draft)).resolves.toEqual({ id: 15 });
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          createdById: 4,
          durations: [15, 45],
          hosts: { create: [{ userId: 8 }, { userId: 12 }] },
        }),
      })
    );
  });

  it("uses the published link's duration and records the admin independently of the client", async () => {
    const api = await caller();
    const input = makeBooking();
    await expect(api.bookForClient({ ...input, duration: 30 })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(api.bookForClient(input)).resolves.toEqual({ uid: "new-booking" });
    expect(mocks.book).toHaveBeenCalledOnce();
    expect(mocks.book).toHaveBeenCalledWith({
      bookingData: expect.objectContaining({
        eventTypeId: 0,
        end: new Date(Date.parse(input.start) + 45 * 60_000).toISOString(),
        responses: { name: "Client", email: "client@example.com" },
      }),
      meetingLink: expect.objectContaining({ id: 15, title: "Dataset coverage", bookedByAdminId: 4 }),
    });
  });

  it("only lists bookings for the email address proved by the verification code", async () => {
    const api = await caller();
    mocks.verify.mockRejectedValueOnce(new Error("invalid code"));
    await expect(api.myBookings({ email: "client@example.com", code: "123456" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(mocks.findBookings).not.toHaveBeenCalled();
    await expect(api.myBookings({ email: " Client@Example.com ", code: "123456" })).resolves.toEqual([]);
    expect(mocks.findBookings).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          meetingLinkId: { not: null },
          attendees: { some: { email: { equals: "client@example.com", mode: "insensitive" } } },
        },
      })
    );
  });

  it("passes notes and distinct guests into the booking service", async () => {
    const api = await caller();
    await api.book({
      ...makeBooking(),
      notes: "Agenda",
      guests: [" guest@example.com ", "GUEST@example.com", "client@example.com"],
    });
    expect(mocks.book).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingData: expect.objectContaining({
          responses: {
            name: "Client",
            email: "client@example.com",
            notes: "Agenda",
            guests: ["guest@example.com"],
          },
        }),
      })
    );
  });

  it("preserves existing notes and guests when the verified booker reschedules", async () => {
    const api = await caller();
    mocks.findBooking.mockResolvedValue({
      description: "Agenda",
      responses: { name: "Client", email: "client@example.com", guests: ["guest@example.com"] },
      attendees: [{ email: "client@example.com" }, { email: "guest@example.com" }],
    });
    const input = { ...makeBooking(), rescheduleUid: "original-booking", code: "123456" };
    await expect(api.book({ ...input, email: "guest@example.com" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await api.book(input);
    expect(mocks.book).toHaveBeenCalledOnce();
    expect(mocks.book).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingData: expect.objectContaining({
          responses: {
            name: "Client",
            email: "client@example.com",
            notes: "Agenda",
            guests: ["guest@example.com"],
          },
        }),
      })
    );
  });

  it("returns only conflict bounds through the signed-in attendee's overlay", async () => {
    const from = new Date("2026-11-01T03:30:00.000Z");
    const to = new Date("2026-11-01T04:00:00.000Z");
    mocks.overlay.mockResolvedValue([{ start: from, end: to, title: "Personal event", source: "Calendar" }]);
    const request = {
      startTime: from.toISOString(),
      endTime: to.toISOString(),
      timeZone: "Asia/Kolkata",
      calendars: [{ credentialId: 18, externalId: "primary" }],
    };
    const api = await caller();
    await expect(api.overlay(request)).resolves.toEqual([{ start: +from, end: +to }]);
    expect(mocks.overlay).toHaveBeenCalledWith(
      expect.objectContaining({
        ctx: expect.objectContaining({ user: expect.objectContaining({ id: 4 }) }),
      })
    );
    mocks.session.mockResolvedValue({ session: null, user: null });
    const anonymous = await caller();
    await expect(anonymous.overlay(request)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.overlay).toHaveBeenCalledOnce();
  });
});
