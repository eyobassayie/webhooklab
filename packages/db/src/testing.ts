import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

/** Every table, children first. */
export const ALL_TABLES = [
  "DeliveryAttempt",
  "Delivery",
  "OutboxEvent",
  "IncomingEvent",
  "Destination",
  "Endpoint",
  "RefreshToken",
  "Membership",
  "Workspace",
  "User",
] as const;

const DB_PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));

/**
 * The URL of a throwaway test database called `name` on the server given by
 * TEST_DATABASE_URL (or DATABASE_URL). Each suite gets its own database, so suites
 * running in parallel never truncate each other's data. Names must end in `_test`,
 * so a misconfigured run can never point the destructive helpers at real data.
 */
export function testDatabaseUrl(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env.TEST_DATABASE_URL ?? env.DATABASE_URL;
  if (!base) throw new Error("DATABASE_URL (or TEST_DATABASE_URL) must be set");
  const url = new URL(base);
  url.pathname = `/${name}`;
  assertTestName(name);
  return url.toString();
}

function assertTestName(db: string | undefined) {
  if (!db?.endsWith("_test")) {
    throw new Error(`Refusing to touch database "${db}": test database names must end in _test`);
  }
}

/** Creates/syncs the schema with a plain `prisma db push` (never a reset). */
export function pushSchema(databaseUrl: string) {
  assertTestName(new URL(databaseUrl).pathname.slice(1));
  try {
    execFileSync("pnpm", ["exec", "prisma", "db", "push", "--skip-generate"], {
      cwd: DB_PACKAGE_DIR,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: "pipe",
    });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`prisma db push to the test database failed:\n${e.stdout}\n${e.stderr}`);
  }
}

/** Empties every table, after double-checking the connected database is a test one. */
export async function truncateAll(databaseUrl: string) {
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
  try {
    const rows = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
    assertTestName(rows[0]?.db);
    await prisma.$executeRawUnsafe(`TRUNCATE ${ALL_TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`);
  } finally {
    await prisma.$disconnect();
  }
}

/** pushSchema + truncateAll: a fresh, empty test database. */
export async function prepareTestDatabase(databaseUrl: string) {
  pushSchema(databaseUrl);
  await truncateAll(databaseUrl);
}
