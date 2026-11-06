import { TEST_EMAIL_DOMAIN, loadTestEnv } from "./load-env";

/** Removes only data created by tests (users on the test email domain). */
async function cleanup() {
  const { prisma } = await import("@webhooklab/db");
  const users = await prisma.user.findMany({
    where: { email: { endsWith: `@${TEST_EMAIL_DOMAIN}` } },
    select: { id: true, memberships: { select: { workspaceId: true } } },
  });
  const workspaceIds = users.flatMap((u) => u.memberships.map((m) => m.workspaceId));
  await prisma.workspace.deleteMany({ where: { id: { in: workspaceIds } } });
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
  await prisma.$disconnect();
}

export default async function setup() {
  loadTestEnv();
  await cleanup();
  return cleanup;
}
