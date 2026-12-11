import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { getTranslate } from "app/_utils";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { MeetingLinkEditor } from "~/meeting-links/MeetingLinkEditor";
import { ShellMainAppDir } from "../ShellMainAppDir";

export default async function MeetingLinksPage() {
  const session = await getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (session?.user.role !== UserPermissionRole.ADMIN) notFound();
  const t = await getTranslate();
  return (
    <ShellMainAppDir heading={t("meeting_links")}>
      <MeetingLinkEditor />
    </ShellMainAppDir>
  );
}
