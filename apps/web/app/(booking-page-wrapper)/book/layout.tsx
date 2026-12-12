import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { getTranslate } from "app/_utils";
import Image from "next/image";
import Link from "next/link";
import type { ReactNode } from "react";

export default async function ScheduleLayout({ children }: { children: ReactNode }) {
  const t = await getTranslate();
  return (
    <main className="text-emphasis mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:py-10">
      <nav
        aria-label={t("meeting_link_navigation")}
        className="border-subtle mb-6 flex flex-wrap items-center justify-between gap-4 border-b pb-4 text-sm">
        <Link
          className="flex h-10 w-28 shrink-0 items-center justify-center overflow-hidden rounded-md bg-neutral-900"
          href="/book">
          <Image
            src="/teenageworks-logo.png"
            alt={MEETING_LINK_ORGANIZER}
            width={96}
            height={96}
            unoptimized
          />
        </Link>
        <Link className="hover:underline" href="/book/my-bookings">
          {t("bookings")}
        </Link>
      </nav>
      {children}
    </main>
  );
}
