import bcrypt from "bcryptjs";
import { Prisma, prisma } from "@webhooklab/db";
import type { LoginInput, RegisterInput } from "@webhooklab/shared";
import { conflict, unauthorized } from "../lib/errors";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_MS,
  generateRefreshToken,
  hashRefreshToken,
  signAccessToken,
} from "../lib/tokens";

const BCRYPT_COST = 10;

// Compared against when the email is unknown, so that response timing doesn't
// reveal which emails are registered.
const DUMMY_HASH = bcrypt.hashSync("webhooklab-timing-equalizer", BCRYPT_COST);

export const publicUserSelect = {
  id: true,
  email: true,
  createdAt: true,
} satisfies Prisma.UserSelect;

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

type Db = Prisma.TransactionClient | typeof prisma;

async function issueTokens(userId: string, db: Db = prisma): Promise<AuthTokens> {
  const refreshToken = generateRefreshToken();
  await db.refreshToken.create({
    data: {
      userId,
      tokenHash: hashRefreshToken(refreshToken),
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    },
  });
  return { accessToken: signAccessToken(userId), refreshToken, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

async function revokeAllForUser(userId: string) {
  await prisma.refreshToken.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

const invalidRefreshToken = () => unauthorized("Invalid refresh token", "INVALID_REFRESH_TOKEN");
const refreshTokenReused = () =>
  unauthorized("Refresh token was already used; all sessions have been revoked", "REFRESH_TOKEN_REUSED");

export async function register(input: RegisterInput) {
  const passwordHash = await bcrypt.hash(input.password, BCRYPT_COST);
  const workspaceName = input.workspaceName ?? `${input.email.split("@")[0]}'s Workspace`;

  try {
    return await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { email: input.email, passwordHash },
        select: publicUserSelect,
      });
      const workspace = await tx.workspace.create({ data: { name: workspaceName } });
      await tx.membership.create({
        data: { userId: user.id, workspaceId: workspace.id, role: "OWNER" },
      });
      const tokens = await issueTokens(user.id, tx);
      return { user, workspace: { ...workspace, role: "OWNER" as const }, tokens };
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw conflict("EMAIL_TAKEN", "An account with this email already exists");
    }
    throw err;
  }
}

export async function login(input: LoginInput) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const valid = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid) throw unauthorized("Invalid email or password", "INVALID_CREDENTIALS");

  const tokens = await issueTokens(user.id);
  return { user: { id: user.id, email: user.email, createdAt: user.createdAt }, tokens };
}

/**
 * Rotates a refresh token: the presented token is revoked and a new pair is
 * issued. Presenting a token that was already revoked means it leaked (or was
 * replayed), so every session of that user is revoked.
 */
export async function refresh(token: string | undefined): Promise<AuthTokens> {
  if (!token) throw invalidRefreshToken();

  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashRefreshToken(token) },
  });
  if (!stored) throw invalidRefreshToken();

  if (stored.revokedAt) {
    await revokeAllForUser(stored.userId);
    throw refreshTokenReused();
  }
  if (stored.expiresAt <= new Date()) throw invalidRefreshToken();

  const rotated = await prisma.$transaction(async (tx) => {
    // Conditional update: only one concurrent request can win the rotation.
    const { count } = await tx.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count === 1 ? issueTokens(stored.userId, tx) : null;
  });

  if (!rotated) {
    await revokeAllForUser(stored.userId);
    throw refreshTokenReused();
  }
  return rotated;
}

export async function logout(token: string | undefined) {
  if (!token) return;
  await prisma.refreshToken.updateMany({
    where: { tokenHash: hashRefreshToken(token), revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function me(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...publicUserSelect,
      memberships: {
        select: { role: true, workspace: true },
        orderBy: { workspace: { createdAt: "asc" } },
      },
    },
  });
  if (!user) throw unauthorized("User no longer exists", "INVALID_TOKEN");

  const { memberships, ...publicUser } = user;
  return {
    user: publicUser,
    workspaces: memberships.map((m) => ({ ...m.workspace, role: m.role })),
  };
}
