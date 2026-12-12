import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { getTranslate } from "app/_utils";
import { renderPublishedMeetingLinks } from "~/meeting-links/PublishedMeetingLinks";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await getTranslate();
  const title = t("meeting_link_schedule") + " | " + MEETING_LINK_ORGANIZER;
  return { title: { absolute: title }, openGraph: { title, siteName: MEETING_LINK_ORGANIZER } };
}

export default function SchedulePage() {
  return renderPublishedMeetingLinks("/book");
}
