import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { cookies, headers } from "next/headers";
import { renderPublishedMeetingLinkScheduler } from "~/meeting-links/PublishedMeetingLinks";

export default async function ScheduleMeetingLinkPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  return renderPublishedMeetingLinkScheduler(slug, session?.user.role === UserPermissionRole.ADMIN);
}
