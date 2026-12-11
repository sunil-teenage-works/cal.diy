import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { meetingLinkSelect } from "@calcom/features/bookings/lib/meetingLinks";
import { prisma } from "@calcom/prisma";
import { BookingStatus, UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { MeetingScheduler } from "~/meeting-links/MeetingScheduler";

export default async function AdminRescheduleMeetingLinkPage({
  params,
}: {
  params: Promise<{ uid: string }>;
}) {
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (session?.user.role !== UserPermissionRole.ADMIN) notFound();
  const { uid } = await params;
  const booking = await prisma.booking.findUnique({
    where: { uid, status: BookingStatus.ACCEPTED, startTime: { gt: new Date() } },
    select: {
      title: true,
      meetingLink: { select: meetingLinkSelect },
      attendees: { orderBy: { id: "asc" }, take: 1, select: { name: true, email: true } },
    },
  });
  const client = booking?.attendees[0];
  if (!booking?.meetingLink || !client) notFound();
  return (
    <>
      <h1 className="mb-5 text-3xl font-semibold">{booking.title}</h1>
      <MeetingScheduler
        admin
        link={booking.meetingLink}
        reschedule={{ ...client, uid, title: booking.title }}
      />
    </>
  );
}
