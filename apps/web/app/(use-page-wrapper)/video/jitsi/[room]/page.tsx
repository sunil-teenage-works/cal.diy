import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import {
  findJitsiBooking,
  jitsiJoinWindow,
  jitsiOrigin,
  jitsiRoomId,
  jitsiRoomToken,
} from "@lib/video/jitsi";
import { captionGrant } from "@lib/video/transcription/access";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { JitsiMeeting } from "~/videos/jitsi-meeting";

export default async function JitsiMeetingPage({ params }: { params: Promise<{ room: string }> }) {
  const parsed = jitsiRoomId.safeParse((await params).room);
  const origin = jitsiOrigin();
  if (!parsed.success || !origin) notFound();
  const room = parsed.data;
  const [booking, session] = await Promise.all([
    findJitsiBooking(room),
    getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) }),
  ]);
  if (!booking || booking.status !== "ACCEPTED") notFound();
  const user = session?.user.impersonatedBy ? undefined : session?.user;
  const organizer = !!user && user.id === booking.userId;
  const attendee = booking.attendees.find(({ email }) => email.toLowerCase() === user?.email?.toLowerCase());
  if (booking.eventType?.calVideoSettings?.requireEmailForGuests && !organizer && !attendee) {
    if (user) notFound();
    redirect(`/auth/login?callbackUrl=${encodeURIComponent(`/video/jitsi/${room}`)}`);
  }
  const { opensAt, closesAt } = jitsiJoinWindow(booking);
  if (Date.now() < opensAt) redirect(`/video/meeting-not-started/${booking.uid}`);
  if (Date.now() >= closesAt) redirect(`/video/meeting-ended/${booking.uid}`);
  const token = jitsiRoomToken(origin, room, user, organizer, closesAt);
  if (!token) notFound();
  const grant = captionGrant(booking.uid, user ? String(user.id) : "jitsi-guest", closesAt, room);
  return (
    <JitsiMeeting
      bookingUid={booking.uid}
      origin={origin}
      room={room}
      token={token}
      grant={grant ?? null}
      organizer={organizer}
      canTranscribe={
        !!grant && organizer && !booking.eventType?.calVideoSettings?.disableTranscriptionForOrganizer
      }
    />
  );
}
