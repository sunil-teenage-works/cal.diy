import process from "node:process";
import { ErrorWithCode } from "@calcom/lib/errors";
import { z } from "zod";

export const normalizedEmail = z.string().trim().toLowerCase().email();

const settings = z.object({
  CRON_SECRET: z.string().min(1),
  TRANSCRIPTION_BUCKET: z.string().min(1),
  MEETING_MINUTES_CC: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(normalizedEmail).refine((values) => new Set(values).size === values.length)),
  GEMINI_API_KEY: z.string().trim().min(1),
  GEMINI_MODEL: z
    .string()
    .trim()
    .regex(/^gemini-[a-z0-9.-]+$/),
  SMTP_HOST: z
    .string()
    .trim()
    .regex(/^[a-z0-9.-]+$/i),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  SMTP_USERNAME: z.string().min(1),
  SMTP_PASSWORD: z.string().min(1),
  SMTP_FROM_EMAIL: normalizedEmail,
  SMTP_FROM_NAME: z
    .string()
    .trim()
    .min(1)
    .max(150)
    .regex(/^[^\r\n]+$/),
});

export type MinutesConfig = z.infer<typeof settings>;

export function readMinutesConfig(
  env: Record<string, string | undefined> = process.env
): MinutesConfig | null {
  if (env.MEETING_MINUTES_ENABLED === undefined || ["", "false"].includes(env.MEETING_MINUTES_ENABLED)) {
    return null;
  }
  if (env.MEETING_MINUTES_ENABLED !== "true") {
    throw ErrorWithCode.Factory.InternalServerError("MEETING_MINUTES_ENABLED must be true or false");
  }
  const result = settings.safeParse({
    ...env,
    SMTP_PORT: env.SMTP_PORT || "587",
    SMTP_FROM_NAME: env.SMTP_FROM_NAME || "Cal.diy Meeting Assistant",
  });
  if (result.success) {
    const recipientCount = result.data.MEETING_MINUTES_CC.length;
    if (recipientCount === 4) return result.data;
    if (recipientCount === 1 && env.MEETING_MINUTES_DEV_ALLOW_SINGLE_CC === "true") return result.data;
    throw ErrorWithCode.Factory.InternalServerError(
      "Invalid meeting minutes configuration: MEETING_MINUTES_CC"
    );
  }
  const names = Array.from(new Set(result.error.issues.map(({ path }) => path[0]))).join(", ");
  throw ErrorWithCode.Factory.InternalServerError(`Invalid meeting minutes configuration: ${names}`);
}
