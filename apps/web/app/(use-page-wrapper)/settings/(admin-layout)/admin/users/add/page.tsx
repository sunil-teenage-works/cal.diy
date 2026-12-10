import { getUserSession } from "@calcom/features/auth/lib/userFromSessionUtils";
import SettingsHeader from "@calcom/features/settings/appDir/SettingsHeader";
import { isAdminOnlyAccountCreation } from "@calcom/lib/auth/isAdminOnlyAccountCreation";
import { UserPermissionRole } from "@calcom/prisma/enums";
import { buildLegacyRequest } from "@lib/buildLegacyCtx";
import { _generateMetadata, getTranslate } from "app/_utils";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import UsersAddView from "~/users/views/users-add-view";

export const generateMetadata = async () =>
  await _generateMetadata(
    (t) => t("add_new_user"),
    (t) => t("admin_users_add_description"),
    undefined,
    undefined,
    "/settings/admin/users/add"
  );

const Page = async () => {
  const { user } = await getUserSession({ req: buildLegacyRequest(await headers(), await cookies()) });
  if (!user) redirect("/auth/login");
  if (user.role !== UserPermissionRole.ADMIN) redirect("/settings/my-account/profile");

  const t = await getTranslate();

  return (
    <SettingsHeader title={t("add_new_user")} description={t("admin_users_add_description")}>
      <UsersAddView adminOnlyAccountCreation={isAdminOnlyAccountCreation()} />
    </SettingsHeader>
  );
};

export default Page;
