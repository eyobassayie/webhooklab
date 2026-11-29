/** `pnpm db:seed`: loads demo data. Refuses production, since the demo password is public. */
import { z } from "zod";
import { prisma } from "@webhooklab/db";
import { DEMO_EMAIL, DEMO_PASSWORD, seedDemo } from "../seed/demo";

const env = z
  .object({
    NODE_ENV: z.string().default("development"),
    ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, "must be 64 hex chars"),
    API_URL: z.url().default("http://localhost:4000"),
    APP_URL: z.url().default("http://localhost:5173"),
  })
  .parse(process.env);

if (env.NODE_ENV === "production" && process.env.SEED_ALLOW_PRODUCTION !== "true") {
  console.error("Refusing to seed demo data (with a well-known password) into a production environment.");
  process.exit(1);
}

try {
  const r = await seedDemo({ encryptionKey: env.ENCRYPTION_KEY, apiUrl: env.API_URL });
  console.log(`
Seeded demo data.

  Sign in:     ${env.APP_URL}/login
  Email:       ${DEMO_EMAIL}
  Password:    ${DEMO_PASSWORD}
  Workspace:   ${r.workspaceName} (${r.workspaceId})

  Endpoints:
${r.endpoints.map((e) => `    ${e.name.padEnd(20)} ${env.API_URL}/in/${e.publicId}`).join("\n")}

  Destination: ${r.destinationUrl}
${r.newSecret ? `  Signing secret (shown once): ${r.newSecret}` : "  (destination already existed; its signing secret is unchanged)"}

  Events: ${r.events} sample events with delivery history.
`);
} finally {
  await prisma.$disconnect();
}
