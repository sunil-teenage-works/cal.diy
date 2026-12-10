import { isAdminOnlyAccountCreation } from "@calcom/lib/auth/isAdminOnlyAccountCreation";
import { _generateMetadata } from "app/_utils";
import VerifyEmailPage from "~/auth/verify-email-view";

export const generateMetadata = async () => {
  return await _generateMetadata(
    (t) => t("verify_email_button"),
    () => "",
    undefined,
    undefined,
    "/auth/verify-email"
  );
};

const ServerPageWrapper = async () => {
  return <VerifyEmailPage adminOnlyAccountCreation={isAdminOnlyAccountCreation()} />;
};

export default ServerPageWrapper;
