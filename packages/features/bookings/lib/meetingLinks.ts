import { OrganizerDefaultConferencingAppType } from "@calcom/app-store/locations";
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
  hosts: { some: {}, none: { user: { locked: true } } },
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
      hosts: {
        orderBy: { userId: "asc" },
        select: {
          user: { select: { ...userSelect, credentials: { select: credentialForCalendarServiceSelect } } },
        },
      },
    },
  });

  if (!link || (!link.published && !allowUnpublished) || !link.hosts.length) {
    throw ErrorWithCode.Factory.NotFound("Meeting link is unavailable");
  }
  if (link.hosts.some(({ user }) => user.locked)) {
    throw ErrorWithCode.Factory.NotFound("Meeting link is unavailable");
  }

  const event = {
    ...getDefaultEvent(link.slug),
    title: link.title,
    eventName: null,
    slug: link.slug,
    description: link.description,
    length: link.defaultDuration,
    metadata: { ...EventTypeMetaDataSchema.parse({}), multipleDuration: link.durations },
    locations: [{ type: OrganizerDefaultConferencingAppType }],
    users: link.hosts.map(({ user }) => withSelectedCalendars(user)),
    isDynamic: false,
  };

  return {
    id: link.id,
    eventType: { ...event, bookingFields: getBookingFieldsWithSystemFields(event) },
  };
}

export type MeetingLinkSchedule = Awaited<ReturnType<typeof loadMeetingLinkSchedule>>;
