import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { prisma } from "@calcom/prisma";
import type { PageProps } from "app/_types";
import { getTranslate } from "app/_utils";
import { notFound } from "next/navigation";
import BookingPage from "../../../booking/[uid]/page";

export async function generateMetadata() {
  const t = await getTranslate();
  const title = t("bookings") + " | " + MEETING_LINK_ORGANIZER;
  return { title: { absolute: title }, robots: { index: false, follow: false } };
}

export default async function PublicBookingPage(props: PageProps) {
  const { uid } = await props.params;
  if (typeof uid !== "string") notFound();
  const booking = await prisma.booking.findUnique({ where: { uid }, select: { meetingLinkId: true } });
  if (!booking?.meetingLinkId) notFound();
  return BookingPage(props);
}
