import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { renderPublishedMeetingLinks } from "~/meeting-links/PublishedMeetingLinks";

export default async function SchedulePage() {
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (!session?.user.id) redirect("/book");

  return (
    <section className="text-emphasis mx-auto max-w-3xl px-3 py-4">
      {await renderPublishedMeetingLinks("/schedule-a-meeting")}
    </section>
  );
}
