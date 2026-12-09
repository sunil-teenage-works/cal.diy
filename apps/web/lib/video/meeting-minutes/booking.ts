import { ErrorWithCode } from "@calcom/lib/errors";
import prisma from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/generated/prisma/client";
import { type MinutesConfig, normalizedEmail } from "./config";
import { meetingTime } from "./email";
import type { MinutesParticipant } from "./transcript";

const jitsi = { type: "jitsi_video", deleted: null } as const;

export function completedBookings(now: Date, activatedAt?: Date) {
  return {
    status: "ACCEPTED",
    endTime: { gte: activatedAt, lte: now },
    OR: [{ rescheduled: null }, { rescheduled: false }],
    references: { some: jitsi },
  } satisfies Prisma.BookingWhereInput;
}

export function readCompletedBooking(bookingId: number, now: Date) {
  return prisma.booking.findFirst({
    where: { id: bookingId, ...completedBookings(now) },
    select: {
      uid: true,
      title: true,
      startTime: true,
      endTime: true,
      userPrimaryEmail: true,
      user: { select: { email: true, name: true, timeZone: true } },
      attendees: { select: { name: true, email: true, timeZone: true }, orderBy: { id: "asc" } },
      eventType: { select: { title: true, timeZone: true } },
      references: { where: jitsi, select: { uid: true }, orderBy: { id: "asc" } },
    },
  });
}

type CompletedBooking = NonNullable<Awaited<ReturnType<typeof readCompletedBooking>>>;

export function bookingParticipants(booking: CompletedBooking, cc: string[]) {
  const organizerEmail = booking.userPrimaryEmail || booking.user?.email;
  const organizerName =
    booking.user?.name ||
    booking.attendees.find(({ email }) => email.toLowerCase() === organizerEmail?.toLowerCase())?.name;
  const organizerDomain = organizerEmail?.split("@").at(-1)?.toLowerCase();
  const companyDomain = cc.every((email) => email.split("@").at(-1) === organizerDomain)
    ? organizerDomain
    : undefined;
  const contacts = organizerEmail
    ? [{ email: organizerEmail, name: organizerName, organizer: true }, ...booking.attendees]
    : booking.attendees;
  const to = new Set<string>();
  const participants: MinutesParticipant[] = [];
  for (const contact of contacts) {
    const email = normalizedEmail.safeParse(contact.email);
    if (!email.success) throw ErrorWithCode.Factory.BadRequest("A booking participant has an invalid email");
    if (to.has(email.data)) continue;
    to.add(email.data);
    const domain = email.data.split("@").at(-1);
    let role: MinutesParticipant["role"] = "unknown";
    if ("organizer" in contact) role = "organizer";
    else if (companyDomain === domain && companyDomain) role = "company-domain";
    else if (companyDomain) role = "external-domain";
    participants.push({
      id: `p${participants.length + 1}`,
      name: contact.name?.trim() || "",
      role,
    });
  }
  if (!to.size) throw ErrorWithCode.Factory.BadRequest("The booking has no email recipients");
  return { to: Array.from(to), participants };
}

export function bookingDetails(booking: CompletedBooking, config: MinutesConfig) {
  const { to, participants } = bookingParticipants(booking, config.MEETING_MINUTES_CC);
  const time = meetingTime(
    booking.startTime,
    booking.endTime,
    booking.eventType?.timeZone || booking.user?.timeZone || booking.attendees[0]?.timeZone
  );
  return {
    to,
    email: {
      title: booking.title,
      date: time.date,
      time: time.time,
      participants: participants.map(({ name }) => name || "Unnamed participant"),
    },
    context: {
      title: booking.title,
      starts_at: booking.startTime.toISOString(),
      ends_at: booking.endTime.toISOString(),
      local_date: time.localDate,
      time_zone: time.timeZone,
      event_type: booking.eventType?.title ?? null,
      participants,
    },
  };
}

export function findBookingCaptures(booking: CompletedBooking, now: Date) {
  return prisma.meetingTranscription.findMany({
    where: {
      bookingUid: booking.uid,
      roomName: { startsWith: "jitsi:" },
      dailyMeetingId: { in: booking.references.map(({ uid }) => uid) },
      expiresAt: { gt: now },
    },
    orderBy: { startedAt: "asc" },
    select: {
      startedAt: true,
      objectName: true,
      partial: true,
      status: true,
      participants: { select: { id: true, displayName: true } },
    },
  });
}
