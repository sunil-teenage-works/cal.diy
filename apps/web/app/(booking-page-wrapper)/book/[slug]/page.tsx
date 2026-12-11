import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { meetingLinkSelect, publishedMeetingLinkWhere } from "@calcom/features/bookings/lib/meetingLinks";
import { prisma } from "@calcom/prisma";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { MeetingScheduler } from "~/meeting-links/MeetingScheduler";

export default async function ScheduleMeetingLinkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [link, session] = await Promise.all([
    prisma.meetingLink.findUnique({
      where: { slug, ...publishedMeetingLinkWhere },
      select: meetingLinkSelect,
    }),
    getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) }),
  ]);
  if (!link) notFound();
  return (
    <>
      <h1 className="mb-2 text-3xl font-semibold">{link.title}</h1>
      {link.description && <p className="text-subtle mb-6 whitespace-pre-wrap">{link.description}</p>}
      <MeetingScheduler link={link} admin={session?.user.role === UserPermissionRole.ADMIN} />
    </>
  );
}
