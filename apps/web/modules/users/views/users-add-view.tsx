"use client";

import { useLocale } from "@calcom/lib/hooks/useLocale";
import { trpc } from "@calcom/trpc/react";
import { Button } from "@calcom/ui/components/button";
import { EmailField, TextField } from "@calcom/ui/components/form";
import { showToast } from "@calcom/ui/components/toast";
import { usePathname, useRouter } from "next/navigation";
import type { FormEvent } from "react";
import type { FormValues } from "../components/UserForm";
import { UserForm } from "../components/UserForm";

function PasswordAccountForm() {
  const { t } = useLocale();
  const router = useRouter();
  const utils = trpc.useUtils();
  const mutation = trpc.viewer.users.addWithPassword.useMutation({
    gcTime: 0,
    onError(error) {
      const code = error.data?.code;
      if (code === "CONFLICT") {
        showToast(t("admin_user_account_conflict"), "error");
      } else if (code === "TOO_MANY_REQUESTS") {
        showToast(t("admin_user_creation_rate_limited"), "error");
      } else {
        showToast(t("error_adding_user"), "error");
      }
    },
  });

  async function createAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const passwordField = form.elements.namedItem("password");
    if (passwordField instanceof HTMLInputElement) passwordField.value = "";

    const result = await mutation
      .mutateAsync({
        name: String(fields.get("name") ?? ""),
        username: String(fields.get("username") ?? ""),
        email: String(fields.get("email") ?? ""),
        password: String(fields.get("password") ?? ""),
      })
      .catch(() => null);
    mutation.reset();
    if (!result) return;

    showToast(t(result.locked ? "admin_user_created_locked" : "user_added_successfully"), "success");
    await utils.viewer.users.list.invalidate();
    router.replace("/settings/admin/users");
  }

  return (
    <form className="space-y-4" onSubmit={createAccount}>
      <TextField label={t("name")} name="name" maxLength={120} required />
      <TextField label={t("username")} name="username" maxLength={64} required />
      <EmailField label={t("email")} name="email" maxLength={254} required />
      <TextField
        label={t("admin_user_initial_password")}
        name="password"
        type="password"
        autoComplete="new-password"
        minLength={15}
        maxLength={72}
        aria-describedby="initial-password-hint"
        required
      />
      <p id="initial-password-hint" className="text-subtle text-sm">
        {t("admin_user_initial_password_hint")}
      </p>
      <Button type="submit" color="primary" loading={mutation.isPending}>
        {t("add")}
      </Button>
    </form>
  );
}

export default function UsersAddView({ adminOnlyAccountCreation }: { adminOnlyAccountCreation: boolean }) {
  return adminOnlyAccountCreation ? <PasswordAccountForm /> : <LegacyUserForm />;
}

function LegacyUserForm() {
  const { t } = useLocale();
  const pathname = usePathname();
  const router = useRouter();
  const utils = trpc.useUtils();

  const mutation = trpc.viewer.users.add.useMutation({
    onSuccess: async () => {
      showToast(t("user_added_successfully"), "success");
      await utils.viewer.users.list.invalidate();
      if (pathname !== null) {
        router.replace(pathname.replace("/add", ""));
      }
    },
    onError: (err) => {
      console.error(err.message);
      showToast(t("error_adding_user"), "error");
    },
  });

  return (
    <UserForm
      submitLabel="add"
      onSubmit={(values: FormValues) => {
        const data: Record<string, unknown> = {
          name: values.name,
          email: values.email,
          username: values.username,
          bio: values.bio,
          timeZone: values.timeZone,
          weekStart: values.weekStart?.value,
          theme: values.theme,
          defaultScheduleId: values.defaultScheduleId,
          locale: values.locale?.value,
          timeFormat: values.timeFormat?.value,
          allowDynamicBooking: values.allowDynamicBooking,
          identityProvider: values.identityProvider?.value,
          role: values.role?.value,
          avatarUrl: values.avatarUrl,
        };
        mutation.mutate(data as Parameters<typeof mutation.mutate>[0]);
      }}
    />
  );
}
