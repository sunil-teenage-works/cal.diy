import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { meetingLinkSelect, publishedMeetingLinkWhere } from "@calcom/features/bookings/lib/meetingLinks";
import { prisma } from "@calcom/prisma";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { PublicMeetingScheduler } from "~/meeting-links/PublicMeetingScheduler";

const getMeeting = cache((slug: string) =>
  prisma.meetingLink.findUnique({
    where: { slug, ...publishedMeetingLinkWhere },
    select: meetingLinkSelect,
  })
);

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const link = await getMeeting((await params).slug);
  if (!link) notFound();
  const title = link.title + " | " + MEETING_LINK_ORGANIZER;
  return {
    title: { absolute: title },
    description: link.description,
    openGraph: { title, description: link.description, siteName: MEETING_LINK_ORGANIZER },
  };
}

export default async function ScheduleMeetingLinkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [link, session] = await Promise.all([
    getMeeting(slug),
    getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) }),
  ]);
  if (!link) notFound();
  return (
    <PublicMeetingScheduler
      link={link}
      signedIn={!!session?.user.id}
      admin={session?.user.role === UserPermissionRole.ADMIN}
    />
  );
}
