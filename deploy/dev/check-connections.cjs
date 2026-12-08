const { createRequire } = require("node:module");
const { resolve } = require("node:path");
const process = require("node:process");

const settings = process.env;

const requireDatabase = createRequire(resolve(__dirname, "../../packages/kysely/package.json"));
const requireApi = createRequire(resolve(__dirname, "../../apps/api/v2/package.json"));
const { Client } = requireDatabase("pg");

async function checkDatabase(name) {
  const target = new URL(settings[name]);
  if (target.protocol !== "postgresql:" || target.hostname !== "database" || target.port !== "5432") {
    throw new Error("Unexpected database host");
  }
  const client = new Client({
    connectionString: target.href,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT current_database() AS db, current_user AS role");
    if (rows[0].db !== "caldiy_dev" || rows[0].role !== "caldiy_dev_user") {
      throw new Error("Unexpected database or role");
    }
  } finally {
    await client.end();
  }
}

async function check() {
  await checkDatabase("DATABASE_URL");
  await checkDatabase("DATABASE_DIRECT_URL");
  if (process.argv[2] !== "api") return;

  await checkDatabase("DATABASE_READ_URL");
  await checkDatabase("DATABASE_WRITE_URL");
  if (settings.REDIS_URL !== "redis://redis:6379") throw new Error("Unexpected Redis host");
  const Redis = requireApi("ioredis");
  const redis = new Redis(settings.REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 5000,
    commandTimeout: 5000,
    retryStrategy: () => null,
  });
  // Let the command reject so client errors stay out of the deployment log.
  redis.on("error", () => {});
  try {
    if ((await redis.ping()) !== "PONG") throw new Error("Redis did not reply to ping");
  } finally {
    redis.disconnect();
  }
}

check().catch(() => {
  console.error("Development database or Redis connection check failed.");
  process.exitCode = 1;
});
