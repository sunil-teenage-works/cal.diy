import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { getTranslate } from "app/_utils";
import { VisitorBookings } from "~/meeting-links/MeetingScheduler";

export async function generateMetadata() {
  const t = await getTranslate();
  return { title: { absolute: t("bookings") + " | " + MEETING_LINK_ORGANIZER } };
}

export default async function VisitorBookingsPage() {
  const t = await getTranslate();
  return (
    <section className="border-subtle bg-default mx-auto max-w-3xl rounded-xl border p-6">
      <h1 className="mb-5 text-3xl font-semibold">{t("bookings")}</h1>
      <VisitorBookings />
    </section>
  );
}
