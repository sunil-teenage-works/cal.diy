import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { WEBAPP_URL } from "@calcom/lib/constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createContext } from "../../../createContext";
import { userAdminRouter } from "./_router";

const mocks = vi.hoisted(() => ({
  getUserSession: vi.fn(),
  findUser: vi.fn(),
  createUser: vi.fn(),
  isReserved: vi.fn(),
}));

vi.mock("@calcom/features/auth/lib/userFromSessionUtils", () => ({ getUserSession: mocks.getUserSession }));
vi.mock("@calcom/features/auth/lib/getLocale", () => ({ getLocale: () => "en" }));
vi.mock("@calcom/features/users/services/userCreationService", () => ({
  UserCreationService: { createUser: mocks.createUser },
}));
vi.mock("@calcom/lib/server/username", () => ({ isUsernameReservedDueToMigration: mocks.isReserved }));
vi.mock("@calcom/prisma", () => ({
  prisma: { user: { findFirst: mocks.findUser } },
  readonlyPrisma: {},
}));

const input = {
  email: "Example@Example.com",
  username: "Example User",
  name: "Example User",
  password: "FixturePassword2026",
};

describe("admin password account creation", () => {
  let actor: number;

  async function getCaller(origin = new URL(WEBAPP_URL).origin) {
    const socket = new Socket();
    const req = Object.assign(new IncomingMessage(socket), {
      method: "POST",
      headers: { origin },
      cookies: {},
    });
    const ctx = await createContext({ req, res: new ServerResponse(req) });
    return userAdminRouter.createCaller(ctx);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ADMIN_ONLY_ACCOUNT_CREATION", "true");
    actor = (actor ?? 0) + 1;
    mocks.getUserSession.mockResolvedValue({ session: {}, user: { id: actor, role: "ADMIN" } });
    mocks.findUser.mockResolvedValue(null);
    mocks.isReserved.mockResolvedValue(false);
    mocks.createUser.mockResolvedValue({ id: 42, locked: false });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("requires an authenticated global administrator", async () => {
    const caller = await getCaller();
    mocks.getUserSession.mockResolvedValueOnce({});
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    mocks.getUserSession.mockResolvedValueOnce({ session: {}, user: { id: actor, role: "USER" } });
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("creates a CAL user with normalized fields and returns only the ID and lock status", async () => {
    const caller = await getCaller();
    await expect(caller.addWithPassword(input)).resolves.toEqual({ id: 42, locked: false });
    expect(mocks.createUser).toHaveBeenCalledWith({
      data: {
        ...input,
        email: "example@example.com",
        username: "example-user",
        identityProvider: "CAL",
        creationSource: "WEBAPP",
        role: "USER",
      },
    });
  });

  it("rejects cross-origin requests and injected roles", async () => {
    const foreignCaller = await getCaller("https://elsewhere.example");
    await expect(foreignCaller.addWithPassword(input)).rejects.toMatchObject({ code: "FORBIDDEN" });

    const caller = await getCaller();
    const invalidInput = { ...input, role: "ADMIN" };
    await expect(caller.addWithPassword(invalidInput)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("rejects legacy collisions, reserved usernames, and passwords above the bcrypt byte limit", async () => {
    const caller = await getCaller();
    mocks.findUser.mockResolvedValueOnce({ id: 51 });
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "CONFLICT" });
    mocks.isReserved.mockResolvedValueOnce(true);
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      caller.addWithPassword({ ...input, password: `Aa1${"🔑".repeat(18)}` })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });

  it("limits repeated attempts by the same administrator", async () => {
    const caller = await getCaller();
    for (let attempt = 0; attempt < 10; attempt++) {
      await caller.addWithPassword(input);
    }
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });

  it("keeps password provisioning disabled when the flag is off", async () => {
    vi.stubEnv("ADMIN_ONLY_ACCOUNT_CREATION", "false");
    const caller = await getCaller();
    await expect(caller.addWithPassword(input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.createUser).not.toHaveBeenCalled();
  });
});
