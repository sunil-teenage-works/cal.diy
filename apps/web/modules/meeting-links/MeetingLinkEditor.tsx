"use client";

import { useLocale } from "@calcom/lib/hooks/useLocale";
import slugify from "@calcom/lib/slugify";
import type { RouterOutputs } from "@calcom/trpc/react";
import { trpc } from "@calcom/trpc/react";
import { Button } from "@calcom/ui/components/button";
import Link from "next/link";
import { useState } from "react";

type AdminList = RouterOutputs["viewer"]["meetingLinks"]["adminList"];
type Draft = Omit<AdminList["links"][number], "id" | "hosts" | "durations"> & {
  id?: number;
  durations: string;
  hostIds: number[];
};

const emptyDraft: Draft = {
  title: "",
  slug: "",
  description: "",
  defaultDuration: 15,
  durations: "15, 30, 45",
  published: false,
  hostIds: [],
};

const fieldClass = "border-default bg-default text-default w-full rounded-md border px-3 py-2";

export function MeetingLinkEditor() {
  const { t } = useLocale();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [hostSearch, setHostSearch] = useState("");
  const [copied, setCopied] = useState<number>();
  const listing = trpc.viewer.meetingLinks.adminList.useQuery();
  const save = trpc.viewer.meetingLinks.save.useMutation({
    async onSuccess() {
      await listing.refetch();
      setDraft(emptyDraft);
    },
  });
  const durations = draft.durations.split(",").map((value) => Number(value.trim()));

  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <section>
        <h2 className="text-emphasis mb-4 font-semibold">{t("meeting_links")}</h2>
        {listing.isPending && <p>{t("loading")}</p>}
        {listing.isError && <p role="alert">{t("something_went_wrong")}</p>}
        {listing.data?.links.length === 0 && <p>{t("meeting_links_empty")}</p>}
        <ul className="space-y-3">
          {listing.data?.links.map((link) => (
            <li key={link.id} className="border-default rounded-md border p-4">
              <p className="text-emphasis font-medium">{link.title}</p>
              <p className="text-subtle text-sm">
                {link.published ? t("meeting_link_published") : t("meeting_link_draft")}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <Button
                  color="secondary"
                  size="sm"
                  onClick={() => {
                    save.reset();
                    setDraft({
                      ...link,
                      durations: link.durations.join(", "),
                      hostIds: link.hosts.map(({ userId }) => userId),
                    });
                  }}>
                  {t("edit")}
                </Button>
                {link.published && (
                  <>
                    <Link className="underline" href={`/schedule-a-meeting/${link.slug}`}>
                      {t("view")}
                    </Link>
                    <Button
                      color="secondary"
                      size="sm"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(
                            new URL(`/book/${link.slug}`, window.location.origin).href
                          );
                          setCopied(link.id);
                        } catch {
                          setCopied(undefined);
                        }
                      }}>
                      {copied === link.id ? t("link_copied") : t("copy_link")}
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
      <section className="border-default rounded-md border p-5">
        <h2 className="text-emphasis mb-4 font-semibold">
          {t(draft.id ? "meeting_link_edit" : "meeting_link_new")}
        </h2>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate({ ...draft, durations, slug: draft.slug || slugify(draft.title) });
          }}>
          <label className="grid gap-1">
            {t("meeting_link_purpose")}
            <input
              className={fieldClass}
              required
              maxLength={120}
              value={draft.title}
              onChange={(event) => setDraft({ ...draft, title: event.target.value })}
            />
          </label>
          <label className="grid gap-1">
            {t("meeting_link_slug")}
            <input
              className={fieldClass}
              maxLength={80}
              placeholder={slugify(draft.title).slice(0, 80)}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              value={draft.slug}
              onChange={(event) => setDraft({ ...draft, slug: event.target.value })}
            />
          </label>
          <label className="grid gap-1">
            {t("description")}
            <textarea
              className={fieldClass}
              rows={3}
              maxLength={2000}
              value={draft.description}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1">
              {t("default_duration")}
              <input
                className={fieldClass}
                required
                min={5}
                max={480}
                type="number"
                value={draft.defaultDuration}
                onChange={(event) => setDraft({ ...draft, defaultDuration: Number(event.target.value) })}
              />
            </label>
            <label className="grid gap-1">
              {t("meeting_link_durations")}
              <input
                className={fieldClass}
                required
                value={draft.durations}
                onChange={(event) => setDraft({ ...draft, durations: event.target.value })}
              />
            </label>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-2">{t("meeting_link_hosts")}</legend>
            <p className="text-subtle text-sm">{t("meeting_link_availability_owner")}</p>
            <input
              className={fieldClass}
              type="search"
              aria-label={t("meeting_link_search_hosts")}
              placeholder={t("meeting_link_search_hosts")}
              value={hostSearch}
              onChange={(event) => setHostSearch(event.target.value)}
            />
            <p className="text-subtle text-sm">
              {t("meeting_link_host_count", { count: draft.hostIds.length })}
            </p>
            <div className="border-default max-h-48 space-y-2 overflow-y-auto rounded-md border p-2">
              {listing.data?.hosts
                .filter(({ name, email }) =>
                  `${name ?? ""} ${email}`.toLowerCase().includes(hostSearch.toLowerCase())
                )
                .map(({ id, name, email }) => (
                  <label key={id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={draft.hostIds.includes(id)}
                      onChange={(event) => {
                        setDraft({
                          ...draft,
                          hostIds: event.target.checked
                            ? [...draft.hostIds, id]
                            : draft.hostIds.filter((hostId) => hostId !== id),
                        });
                      }}
                    />
                    <span>{name ? `${name} (${email})` : email}</span>
                  </label>
                ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={draft.published}
              onChange={(event) => setDraft({ ...draft, published: event.target.checked })}
            />
            {t("meeting_link_published")}
          </label>
          {save.isError && (
            <p role="alert">
              {t(
                save.error.data?.code === "CONFLICT" ? "meeting_link_slug_exists" : "meeting_link_save_failed"
              )}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="submit"
              loading={save.isPending}
              disabled={!durations.includes(draft.defaultDuration)}>
              {t("save")}
            </Button>
            {draft.id && (
              <Button
                color="secondary"
                onClick={() => {
                  save.reset();
                  setDraft(emptyDraft);
                }}>
                {t("cancel")}
              </Button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
