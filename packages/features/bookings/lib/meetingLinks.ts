import { OrganizerDefaultConferencingAppType } from "@calcom/app-store/locations";
import { isManagedJitsiConfigured, JITSI_LOCATION_TYPE } from "@calcom/features/conferencing/lib/managedJitsi";
import { getDefaultEvent } from "@calcom/features/eventtypes/lib/defaultEvents";
import { withSelectedCalendars } from "@calcom/features/users/repositories/UserRepository";
import { ErrorWithCode } from "@calcom/lib/errors";
import { prisma } from "@calcom/prisma";
import type { Prisma } from "@calcom/prisma/client";
import { credentialForCalendarServiceSelect } from "@calcom/prisma/selects/credential";
import { userSelect } from "@calcom/prisma/selects/user";
import { EventTypeMetaDataSchema } from "@calcom/prisma/zod-utils";
import { getBookingFieldsWithSystemFields } from "./getBookingFields";

export const meetingLinkSelect = {
  id: true,
  slug: true,
  title: true,
  description: true,
  defaultDuration: true,
  durations: true,
} satisfies Prisma.MeetingLinkSelect;

export type MeetingLinkSummary = Prisma.MeetingLinkGetPayload<{ select: typeof meetingLinkSelect }>;

export const publishedMeetingLinkWhere = {
  published: true,
  createdBy: { locked: false },
} satisfies Prisma.MeetingLinkWhereInput;

export async function loadMeetingLinkSchedule(
  where: Prisma.MeetingLinkWhereUniqueInput,
  { allowUnpublished = false } = {}
) {
  const link = await prisma.meetingLink.findUnique({
    where,
    select: {
      ...meetingLinkSelect,
      published: true,
      createdBy: { select: { ...userSelect, credentials: { select: credentialForCalendarServiceSelect } } },
      hosts: {
        orderBy: { userId: "asc" },
        where: { user: { locked: false } },
        select: {
          user: { select: { id: true, email: true, name: true, timeZone: true, locale: true } },
        },
      },
    },
  });

  if (!link?.createdBy || link.createdBy.locked || (!link.published && !allowUnpublished)) {
    throw ErrorWithCode.Factory.NotFound("Meeting link is unavailable");
  }

  const organizer = withSelectedCalendars(link.createdBy);
  const event = {
    ...getDefaultEvent(link.slug),
    disableGuests: false,
    hideOrganizerEmail: true,
    title: link.title,
    eventName: null,
    slug: link.slug,
    description: link.description,
    length: link.defaultDuration,
    metadata: { ...EventTypeMetaDataSchema.parse({}), multipleDuration: link.durations },
    locations: [{ type: isManagedJitsiConfigured() ? JITSI_LOCATION_TYPE : OrganizerDefaultConferencingAppType }],
    userId: organizer.id,
    users: [organizer],
    isDynamic: false,
  };

  return {
    id: link.id,
    invitedHosts: link.hosts.flatMap(({ user }) => (user.id === organizer.id ? [] : [user])),
    eventType: { ...event, bookingFields: getBookingFieldsWithSystemFields(event) },
  };
}

export type MeetingLinkSchedule = Awaited<ReturnType<typeof loadMeetingLinkSchedule>>;
