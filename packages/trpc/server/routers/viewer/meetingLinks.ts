import process from "node:process";
import { verifyCodeUnAuthenticated } from "@calcom/features/auth/lib/verifyCodeUnAuthenticated";
import { getRegularBookingService } from "@calcom/features/bookings/di/RegularBookingService.container";
import { loadMeetingLinkSchedule, meetingLinkSelect } from "@calcom/features/bookings/lib/meetingLinks";
import { getAvailableSlotsService } from "@calcom/features/di/containers/AvailableSlots";
import { checkRateLimitAndThrowError } from "@calcom/lib/checkRateLimitAndThrowError";
import { timeZoneSchema } from "@calcom/lib/dayjs/timeZone.schema";
import { HttpError } from "@calcom/lib/http-error";
import { hashEmail } from "@calcom/lib/server/PiiHasher";
import { prisma } from "@calcom/prisma";
import { Prisma } from "@calcom/prisma/client";
import { BookingStatus, CreationSource } from "@calcom/prisma/enums";
import { bookingResponses } from "@calcom/prisma/zod-utils";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import authedProcedure, { authedAdminProcedure } from "../../procedures/authedProcedure";
import publicProcedure from "../../procedures/publicProcedure";
import { router } from "../../trpc";

const DAY = 86_400_000;
const duration = z.number().int().min(5).max(480);
const slug = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((value) => value !== "my-bookings");
const email = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
const time = z.string().datetime();
const pageInput = z
  .object({
    id: z.number().int().positive().optional(),
    title: z.string().trim().min(1).max(120),
    slug,
    description: z.string().trim().max(2000),
    durations: z.array(duration).min(1).max(12),
    defaultDuration: duration,
    hostIds: z.array(z.number().int().positive()).max(25),
    published: z.boolean(),
  })
  .refine(({ durations, defaultDuration }) => durations.includes(defaultDuration));

const bookingInput = z.object({
  slug,
  duration,
  start: time,
  timeZone: timeZoneSchema,
  title: z.string().trim().max(120),
  name: z.string().trim().min(1).max(120),
  email,
  notes: z.string().trim().max(2000).optional(),
  guests: z.array(email).max(10).optional(),
  rescheduleUid: z.string().min(1).max(64).optional(),
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});

async function confirmVisitorEmail(address: string, code?: string) {
  if (!process.env.CALENDSO_ENCRYPTION_KEY || !code) throw new TRPCError({ code: "FORBIDDEN" });
  try {
    await verifyCodeUnAuthenticated(address, code);
  } catch {
    throw new TRPCError({ code: "FORBIDDEN", message: "Invalid verification code" });
  }
}

async function book(input: z.infer<typeof bookingInput>, bookedByAdminId?: number) {
  if (input.rescheduleUid && !bookedByAdminId) await confirmVisitorEmail(input.email, input.code);
  const schedule = await loadMeetingLinkSchedule(
    { slug: input.slug },
    { allowUnpublished: !!input.rescheduleUid }
  );
  let notes = input.notes;
  let guests = input.guests;
  if (input.rescheduleUid) {
    const original = await prisma.booking.findFirst({
      where: {
        uid: input.rescheduleUid,
        meetingLinkId: schedule.id,
        status: BookingStatus.ACCEPTED,
        startTime: { gt: new Date() },
        attendees: { some: { email: { equals: input.email, mode: "insensitive" } } },
      },
      select: {
        description: true,
        responses: true,
        attendees: { orderBy: { id: "asc" }, take: 1, select: { email: true } },
      },
    });
    if (!original || original.attendees[0]?.email.toLowerCase() !== input.email) {
      throw new TRPCError({ code: "NOT_FOUND" });
    }
    notes ??= original.description ?? undefined;
    const originalResponses = bookingResponses.safeParse(original.responses);
    guests ??= originalResponses.success ? originalResponses.data?.guests : undefined;
  }
  if (!schedule.eventType.metadata.multipleDuration?.includes(input.duration)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Choose an available duration" });
  }
  const start = new Date(input.start).getTime();
  if (start <= Date.now()) throw new TRPCError({ code: "BAD_REQUEST" });
  try {
    const booking = await getRegularBookingService().bookMeetingLink({
      meetingLink: { ...schedule, bookedByAdminId, title: input.title || schedule.eventType.title },
      bookingData: {
        eventTypeId: 0,
        eventTypeSlug: input.slug,
        start: input.start,
        end: new Date(start + input.duration * 60_000).toISOString(),
        timeZone: input.timeZone,
        language: "en",
        metadata: {},
        creationSource: CreationSource.WEBAPP,
        rescheduleUid: input.rescheduleUid,
        responses: {
          name: input.name,
          email: input.email,
          notes,
          guests:
            guests && Array.from(new Set(guests.filter((guest) => guest.toLowerCase() !== input.email))),
        },
      },
    });
    if (!booking.uid) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
    return { uid: String(booking.uid) };
  } catch (error) {
    if (error instanceof HttpError && error.statusCode < 500) {
      throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
    }
    throw error;
  }
}

export const meetingLinksRouter = router({
  adminList: authedAdminProcedure.query(async ({ ctx }) => {
    const [links, hosts] = await Promise.all([
      ctx.prisma.meetingLink.findMany({
        select: { ...meetingLinkSelect, published: true, hosts: { select: { userId: true } } },
        orderBy: { title: "asc" },
      }),
      ctx.prisma.user.findMany({
        where: { locked: false },
        select: { id: true, name: true, email: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      }),
    ]);
    return { links, hosts };
  }),
  save: authedAdminProcedure.input(pageInput).mutation(async ({ ctx, input }) => {
    const { id, hostIds, ...fields } = input;
    const uniqueHostIds = Array.from(new Set(hostIds));
    const hosts = await ctx.prisma.user.count({ where: { id: { in: uniqueHostIds }, locked: false } });
    if (hosts !== uniqueHostIds.length) throw new TRPCError({ code: "BAD_REQUEST" });
    const data = { ...fields, durations: Array.from(new Set(fields.durations)).sort((a, b) => a - b) };
    const create = uniqueHostIds.map((userId) => ({ userId }));
    try {
      if (id) {
        return await ctx.prisma.$transaction(async (tx) => {
          await tx.meetingLink.updateMany({
            where: { id, createdById: null },
            data: { createdById: ctx.user.id },
          });
          return tx.meetingLink.update({
            where: { id },
            data: { ...data, hosts: { deleteMany: {}, create } },
            select: meetingLinkSelect,
          });
        });
      }
      return await ctx.prisma.meetingLink.create({
        data: { ...data, createdById: ctx.user.id, hosts: { create } },
        select: meetingLinkSelect,
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new TRPCError({ code: "CONFLICT", message: "This meeting link already exists" });
      }
      throw error;
    }
  }),
  slots: publicProcedure
    .input(
      z.object({
        slug,
        duration,
        startTime: time,
        endTime: time,
        timeZone: timeZoneSchema,
        rescheduleUid: z.string().min(1).max(64).optional(),
      })
    )
    .query(async ({ input }) => {
      const start = Date.parse(input.startTime);
      const end = Date.parse(input.endTime);
      if (start >= end || end - start > 32 * DAY || end <= Date.now()) {
        throw new TRPCError({ code: "BAD_REQUEST" });
      }
      if (input.rescheduleUid) {
        const booking = await prisma.booking.findUnique({
          where: {
            uid: input.rescheduleUid,
            meetingLink: { slug: input.slug },
            status: BookingStatus.ACCEPTED,
            startTime: { gt: new Date() },
          },
          select: { id: true },
        });
        if (!booking) throw new TRPCError({ code: "NOT_FOUND" });
      }
      const meetingLinkSchedule = await loadMeetingLinkSchedule(
        { slug: input.slug },
        { allowUnpublished: !!input.rescheduleUid }
      );
      if (!meetingLinkSchedule.eventType.metadata.multipleDuration?.includes(input.duration)) {
        throw new TRPCError({ code: "BAD_REQUEST" });
      }
      const { slots } = await getAvailableSlotsService().getAvailableSlots({
        input: { ...input, isTeamEvent: false },
        meetingLinkSchedule,
      });
      return slots;
    }),
  overlay: authedProcedure
    .input(
      z.object({
        startTime: time,
        endTime: time,
        timeZone: timeZoneSchema,
        calendars: z
          .array(z.object({ credentialId: z.number().int().positive(), externalId: z.string().min(1) }))
          .min(1)
          .max(50),
      })
    )
    .query(async ({ ctx, input }) => {
      const range = Date.parse(input.endTime) - Date.parse(input.startTime);
      if (range <= 0 || range > 32 * DAY) throw new TRPCError({ code: "BAD_REQUEST" });
      const { calendarOverlayHandler } = await import("./availability/calendarOverlay.handler");
      const conflicts = await calendarOverlayHandler({
        ctx,
        input: {
          dateFrom: input.startTime,
          dateTo: input.endTime,
          loggedInUsersTz: input.timeZone,
          calendarsToLoad: input.calendars,
        },
      });
      return conflicts.map(({ start, end }) => ({
        start: new Date(start).getTime(),
        end: new Date(end).getTime(),
      }));
    }),
  book: publicProcedure.input(bookingInput).mutation(async ({ input }) => {
    await checkRateLimitAndThrowError({
      rateLimitingType: "core",
      identifier: `meeting-link-book:${hashEmail(input.email)}`,
    });
    return book(input);
  }),
  bookForClient: authedAdminProcedure
    .input(bookingInput)
    .mutation(({ input, ctx }) => book(input, ctx.user.id)),
  myBookings: publicProcedure
    .input(
      z.object({
        email,
        code: z.string().regex(/^\d{6}$/),
        cursor: z.number().int().positive().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await confirmVisitorEmail(input.email, input.code);
      const bookings = await ctx.prisma.booking.findMany({
        where: {
          meetingLinkId: { not: null },
          attendees: { some: { email: { equals: input.email, mode: "insensitive" } } },
        },
        select: {
          id: true,
          uid: true,
          title: true,
          startTime: true,
          endTime: true,
          status: true,
          meetingLink: { select: meetingLinkSelect },
          attendees: {
            orderBy: { id: "asc" },
            select: { name: true, email: true },
            take: 1,
          },
        },
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        orderBy: { id: "desc" },
        take: 25,
      });
      return bookings.map(({ attendees, ...booking }) => {
        const booker = attendees[0];
        const canReschedule = booker?.email.toLowerCase() === input.email;
        return { ...booking, canReschedule, attendees: canReschedule ? [{ name: booker.name }] : [] };
      });
    }),
});
