import { prisma, type Prisma } from "@webhooklab/db";
import { encryptSecret, generateSigningSecret, validateDestinationUrl } from "@webhooklab/security";
import type { CreateDestinationInput, UpdateDestinationInput } from "@webhooklab/shared";
import { env } from "../env";
import { notFound } from "../lib/errors";

/** Public shape: secretEncrypted is never selected, so it can't leak by accident. */
const destinationSelect = {
  id: true,
  workspaceId: true,
  name: true,
  url: true,
  active: true,
  createdAt: true,
} satisfies Prisma.DestinationSelect;

/** Throws SsrfError (→ 400 SSRF_BLOCKED / DNS_RESOLUTION_FAILED) unless the URL is safe. */
async function assertSafeUrl(url: string) {
  await validateDestinationUrl(url, { allowPrivate: env.ALLOW_PRIVATE_DESTINATIONS });
}

const encrypt = (secret: string) => encryptSecret(secret, env.ENCRYPTION_KEY);

export async function list(workspaceId: string) {
  return prisma.destination.findMany({
    where: { workspaceId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: destinationSelect,
  });
}

/** Returns the plaintext secret: the only time it is shown besides rotation. */
export async function create(workspaceId: string, input: CreateDestinationInput) {
  await assertSafeUrl(input.url);
  const secret = input.secret ?? generateSigningSecret();
  const destination = await prisma.destination.create({
    data: {
      workspaceId,
      name: input.name,
      url: input.url,
      active: input.active ?? true,
      secretEncrypted: encrypt(secret),
    },
    select: destinationSelect,
  });
  return { ...destination, secret };
}

export async function getOwned(workspaceId: string, id: string) {
  const destination = await prisma.destination.findFirst({
    where: { id, workspaceId },
    select: destinationSelect,
  });
  if (!destination) throw notFound("Destination not found");
  return destination;
}

// update/delete with { id, workspaceId }: P2025 (no row in this workspace) → 404.

export async function update(workspaceId: string, id: string, input: UpdateDestinationInput) {
  if (input.url !== undefined) {
    await getOwned(workspaceId, id); // 404 before SSRF details for foreign IDs
    await assertSafeUrl(input.url);
  }
  return prisma.destination.update({
    where: { id, workspaceId },
    data: input,
    select: destinationSelect,
  });
}

export async function rotateSecret(workspaceId: string, id: string) {
  const secret = generateSigningSecret();
  const destination = await prisma.destination.update({
    where: { id, workspaceId },
    data: { secretEncrypted: encrypt(secret) },
    select: destinationSelect,
  });
  return { ...destination, secret };
}

export async function remove(workspaceId: string, id: string) {
  await prisma.destination.delete({ where: { id, workspaceId } });
}
