import { execFileSync } from "node:child_process";
import { REPO_ROOT, loadTestEnv } from "./load-env";

const TABLES = [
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
];

/** Creates/syncs the test database schema (plain db push, no reset) and empties it. */
export default async function setup() {
  loadTestEnv();

  try {
    execFileSync("pnpm", ["--filter", "@webhooklab/db", "exec", "prisma", "db", "push", "--skip-generate"], {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: "pipe",
    });
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`prisma db push to the test database failed:\n${e.stdout}\n${e.stderr}`);
  }

  const { prisma } = await import("@webhooklab/db");
  const rows = await prisma.$queryRaw<{ db: string }[]>`SELECT current_database() AS db`;
  const db = rows[0]?.db;
  if (!db?.endsWith("_test")) throw new Error(`Refusing to truncate non-test database ${db}`);
  await prisma.$executeRawUnsafe(`TRUNCATE ${TABLES.map((t) => `"${t}"`).join(", ")} CASCADE`);
  await prisma.$disconnect();
}
