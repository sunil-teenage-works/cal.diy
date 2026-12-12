import { MEETING_LINK_ORGANIZER } from "@calcom/features/bookings/lib/meetingLinkBrand";
import { meetingLinkSelect, publishedMeetingLinkWhere } from "@calcom/features/bookings/lib/meetingLinks";
import { prisma } from "@calcom/prisma";
import { Icon } from "@calcom/ui/components/icon";
import { getTranslate } from "app/_utils";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MeetingScheduler } from "./MeetingScheduler";

export async function renderPublishedMeetingLinks(basePath: "/book" | "/schedule-a-meeting") {
  const [t, links] = await Promise.all([
    getTranslate(),
    prisma.meetingLink.findMany({
      where: publishedMeetingLinkWhere,
      select: meetingLinkSelect,
      orderBy: { title: "asc" },
    }),
  ]);
  if (basePath === "/book") {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <header className="border-subtle bg-default space-y-1 rounded-xl border p-6">
          <p className="text-subtle text-sm font-medium">{MEETING_LINK_ORGANIZER}</p>
          <h1 className="text-2xl font-semibold">{t("meeting_link_schedule")}</h1>
          <p className="text-subtle text-sm">{t("meeting_link_choose_purpose")}</p>
        </header>
        {!links.length && <p>{t("meeting_links_empty")}</p>}
        {!!links.length && (
          <ul className="border-subtle divide-subtle bg-default divide-y overflow-hidden rounded-xl border">
            {links.map((link) => (
              <li key={link.id}>
                <Link
                  className="hover:bg-muted focus-visible:bg-muted block space-y-2 px-6 py-5"
                  href={"/book/" + link.slug}>
                  <h2 className="font-semibold">{link.title}</h2>
                  {link.description && (
                    <p className="text-subtle whitespace-pre-wrap text-sm">{link.description}</p>
                  )}
                  <span className="bg-muted inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium">
                    <Icon name="clock" className="size-3.5" />
                    {t("meeting_link_duration_options", {
                      durations: link.durations.join(" / "),
                      interpolation: { escapeValue: false },
                    })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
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
              href={`${basePath}/${link.slug}`}>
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

export async function renderPublishedMeetingLinkScheduler(slug: string, admin: boolean) {
  const link = await prisma.meetingLink.findUnique({
    where: { slug, ...publishedMeetingLinkWhere },
    select: meetingLinkSelect,
  });
  if (!link) notFound();

  return (
    <>
      <h1 className="mb-2 text-3xl font-semibold">{link.title}</h1>
      {link.description && <p className="text-subtle mb-6 whitespace-pre-wrap">{link.description}</p>}
      <MeetingScheduler link={link} admin={admin} />
    </>
  );
}
