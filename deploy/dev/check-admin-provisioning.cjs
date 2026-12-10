const { randomBytes } = require("node:crypto");

const loopback = "http://127.0.0.1:13000";
const origin = process.env.DEV_WEB_ORIGIN;
const adminEmail = "admin-smoke@example.invalid";
const adminPassword = process.env.DEV_TEST_ADMIN_PASSWORD;
const user = {
  name: "Provisioning Smoke User",
  username: "provisioning-smoke-user",
  email: "user-smoke@example.invalid",
  password: `Aa1${randomBytes(24).toString("hex")}`,
};

async function expectStatus(label, response, status) {
  if (response.status !== status) {
    throw new Error(`${label}: expected ${status}, received ${response.status}`);
  }
  return response;
}

function post(path, input, cookie) {
  const headers = { "content-type": "application/json", origin };
  if (cookie) headers.cookie = cookie;
  return fetch(loopback + path, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
    redirect: "manual",
  });
}

async function signIn(email, password) {
  const csrf = await expectStatus("CSRF", await fetch(loopback + "/api/auth/csrf"), 200);
  const { csrfToken } = await csrf.json();
  const cookies = csrf.headers.getSetCookie().map((header) => header.split(";")[0]);
  const response = await fetch(loopback + "/api/auth/callback/credentials", {
    method: "POST",
    headers: { cookie: cookies.join("; "), origin },
    body: new URLSearchParams({ email, password, csrfToken, callbackUrl: origin, json: "true" }),
    redirect: "manual",
  });
  const sessionCookie = response.headers
    .getSetCookie()
    .map((header) => header.split(";")[0])
    .filter((cookie) => /next-auth\.session-token(?:\.\d+)?=.+/.test(cookie))
    .join("; ");
  if (!sessionCookie) throw new Error(`Credentials login did not issue a session (${response.status})`);

  const sessionResponse = await fetch(loopback + "/api/auth/session", {
    headers: { cookie: sessionCookie },
  });
  const session = await sessionResponse.json();
  if (session?.user?.email !== email) throw new Error("Credentials session did not identify the test user");
  return sessionCookie;
}

async function main() {
  if (!origin?.startsWith("https://dev.") || !adminPassword) {
    throw new Error("Expected a disposable dev image test configuration");
  }

  if (process.argv[2] === "bootstrap") {
    await expectStatus(
      "Bootstrap disposable database",
      await post("/api/auth/setup", {
        username: "provisioning-smoke-admin",
        full_name: "Provisioning Smoke Admin",
        email_address: adminEmail,
        password: adminPassword,
      }),
      200
    );
    await signIn(adminEmail, adminPassword);
    return;
  }
  if (process.argv[2] !== "verify") throw new Error("Expected bootstrap or verify");

  const login = await expectStatus("Login page", await fetch(loopback + "/auth/login"), 200);
  const loginHtml = await login.text();
  if (!loginHtml.includes('data-testid="login-form"') || /<a\b[^>]*href="[^"]*\/signup/.test(loginHtml)) {
    throw new Error("Login must show the credentials form without a signup link");
  }
  await expectStatus(
    "Legacy signup URL",
    await fetch(loopback + "/auth/signup", { redirect: "manual" }),
    308
  );
  const signup = await fetch(loopback + "/signup?token=smoke-invite", { redirect: "manual" });
  if (!signup.headers.get("location")?.endsWith("/auth/login")) {
    throw new Error(`Signup did not redirect to login (${signup.status})`);
  }
  await expectStatus("Public signup", await post("/api/auth/signup", user), 403);
  await expectStatus(
    "Invite signup",
    await post("/api/auth/signup", { ...user, token: "smoke-invite" }),
    403
  );
  await expectStatus("Public setup", await post("/api/auth/setup", {}), 403);
  await expectStatus(
    "Anonymous creation",
    await post("/api/trpc/users/addWithPassword", { json: user }),
    401
  );

  const adminCookie = await signIn(adminEmail, adminPassword);
  const adminPage = await expectStatus(
    "Admin add-user page",
    await fetch(loopback + "/settings/admin/users/add", {
      headers: { cookie: adminCookie },
      redirect: "manual",
    }),
    200
  );
  if (!(await adminPage.text()).includes('name="password"')) {
    throw new Error("Admin add-user page must render an initial password field");
  }
  const created = await expectStatus(
    "Admin account creation",
    await post("/api/trpc/users/addWithPassword", { json: user }, adminCookie),
    200
  );
  const result = (await created.json())?.result?.data?.json;
  if (!Number.isInteger(result?.id) || result.locked !== false || Object.keys(result).length !== 2) {
    throw new Error("Admin creation returned an unexpected result");
  }

  const userCookie = await signIn(user.email, user.password);
  await expectStatus(
    "Regular user creation",
    await post("/api/trpc/users/addWithPassword", { json: user }, userCookie),
    401
  );
  console.info("Admin provisioning smoke test passed");
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
