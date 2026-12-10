import { UserCreationService } from "@calcom/features/users/services/userCreationService";
import { isAdminOnlyAccountCreation } from "@calcom/lib/auth/isAdminOnlyAccountCreation";
import { isPasswordValid } from "@calcom/lib/auth/isPasswordValid";
import { WEBAPP_URL } from "@calcom/lib/constants";
import { emailSchema } from "@calcom/lib/emailSchema";
import logger from "@calcom/lib/logger";
import { isPrismaError } from "@calcom/lib/server/getServerErrorFromUnknown";
import { isUsernameReservedDueToMigration } from "@calcom/lib/server/username";
import slugify from "@calcom/lib/slugify";
import { CreationSource, IdentityProvider, UserPermissionRole } from "@calcom/prisma/enums";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import type { TRPCContext } from "../../../createContext";

export const adminAccountInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.string().trim().toLowerCase().pipe(emailSchema),
    username: z
      .string()
      .trim()
      .max(64)
      .refine((value) => !value.includes("+"))
      .transform((value) => slugify(value))
      .pipe(z.string().min(1).max(64)),
    password: z
      .string()
      .min(15)
      .max(72)
      .refine((value) => Buffer.byteLength(value, "utf8") <= 72 && isPasswordValid(value)),
  })
  .strict();

const attemptsByAdmin = new Map<number, number>();
let windowEndsAt = 0;

export async function addUserWithPassword({
  ctx,
  input,
}: {
  ctx: Pick<TRPCContext, "prisma"> & { req?: TRPCContext["req"]; user: { id: number } };
  input: z.output<typeof adminAccountInput>;
}) {
  if (!isAdminOnlyAccountCreation()) throw new TRPCError({ code: "FORBIDDEN" });
  if (ctx.req?.method !== "POST" || ctx.req.headers.origin !== new URL(WEBAPP_URL).origin) {
    throw new TRPCError({ code: "FORBIDDEN" });
  }

  const now = Date.now();
  if (now >= windowEndsAt) {
    attemptsByAdmin.clear();
    windowEndsAt = now + 60_000;
  }
  const attempts = attemptsByAdmin.get(ctx.user.id) ?? 0;
  if (attempts >= 10 || (!attempts && attemptsByAdmin.size >= 1_000)) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS" });
  }
  attemptsByAdmin.set(ctx.user.id, attempts + 1);

  try {
    const [existingUser, reservedUsername] = await Promise.all([
      ctx.prisma.user.findFirst({
        where: {
          OR: [
            { email: { equals: input.email, mode: "insensitive" } },
            { username: input.username, organizationId: null },
          ],
        },
        select: { id: true },
      }),
      isUsernameReservedDueToMigration(input.username),
    ]);
    if (existingUser || reservedUsername) throw new TRPCError({ code: "CONFLICT" });

    const { id, locked } = await UserCreationService.createUser({
      data: {
        ...input,
        role: UserPermissionRole.USER,
        identityProvider: IdentityProvider.CAL,
        creationSource: CreationSource.WEBAPP,
      },
    });
    logger.info("Administrator provisioned an account", { actorId: ctx.user.id, userId: id, locked });
    return { id, locked };
  } catch (error) {
    if (error instanceof TRPCError) throw error;
    if (isPrismaError(error) && error.code === "P2002") throw new TRPCError({ code: "CONFLICT" });

    // Prisma errors can contain the failed write arguments.
    logger.error("Administrator account creation failed", { actorId: ctx.user.id });
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR" });
  }
}
