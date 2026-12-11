import { renderPublishedMeetingLinks } from "~/meeting-links/PublishedMeetingLinks";

export const dynamic = "force-dynamic";

export default function SchedulePage() {
  return renderPublishedMeetingLinks("/book");
}
