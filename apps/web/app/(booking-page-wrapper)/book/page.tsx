import { meetingLinkSelect, publishedMeetingLinkWhere } from "@calcom/features/bookings/lib/meetingLinks";
import { prisma } from "@calcom/prisma";
import { getTranslate } from "app/_utils";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function SchedulePage() {
  const [t, links] = await Promise.all([
    getTranslate(),
    prisma.meetingLink.findMany({
      where: publishedMeetingLinkWhere,
      select: meetingLinkSelect,
      orderBy: { title: "asc" },
    }),
  ]);
  return (
    <>
      <h1 className="mb-2 text-3xl font-semibold">{t("meeting_link_schedule")}</h1>
      <p className="text-subtle mb-6">{t("meeting_link_choose_purpose")}</p>
      {!links.length && <p>{t("meeting_links_empty")}</p>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {links.map((link) => (
          <li key={link.id}>
            <Link
              className="border-default hover:bg-muted block h-full rounded-md border p-5"
              href={`/book/${link.slug}`}>
              <h2 className="font-semibold">{link.title}</h2>
              {link.description && (
                <p className="text-subtle mt-1 whitespace-pre-wrap text-sm">{link.description}</p>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
