import { getTranslate } from "app/_utils";
import { VisitorBookings } from "~/meeting-links/MeetingScheduler";

export default async function VisitorBookingsPage() {
  const t = await getTranslate();
  return (
    <>
      <h1 className="mb-5 text-3xl font-semibold">{t("bookings")}</h1>
      <VisitorBookings />
    </>
  );
}
