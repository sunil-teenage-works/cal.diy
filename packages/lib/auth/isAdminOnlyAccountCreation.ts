import process from "node:process";

export function isAdminOnlyAccountCreation() {
  return process.env.ADMIN_ONLY_ACCOUNT_CREATION === "true";
}
