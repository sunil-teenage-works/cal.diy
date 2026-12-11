import { getServerSession } from "@calcom/features/auth/lib/getServerSession";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { getTranslate } from "app/_utils";
import { cookies, headers } from "next/headers";
import Link from "next/link";
import type { ReactNode } from "react";

export default async function ScheduleLayout({ children }: { children: ReactNode }) {
  const [t, session] = await Promise.all([
    getTranslate(),
    getServerSession({ req: buildLegacyRequest(await headers(), await cookies()) }),
  ]);
  const admin = session?.user.role === UserPermissionRole.ADMIN;
  return (
    <main className="text-emphasis mx-auto max-w-3xl px-5 py-10">
      <nav
        aria-label={t("meeting_link_navigation")}
        className="border-default mb-8 flex flex-wrap gap-5 border-b pb-4">
        <Link
          className="hover:underline"
          href={session?.user.id ? "/bookings/upcoming" : "/book/my-bookings"}>
          {t("bookings")}
        </Link>
        {admin && (
          <Link className="hover:underline" href="/meeting-links">
            {t("meeting_links")}
          </Link>
        )}
        <Link className="hover:underline" href="/book">
          {t("meeting_link_schedule")}
        </Link>
      </nav>
      {children}
    </main>
  );
}
