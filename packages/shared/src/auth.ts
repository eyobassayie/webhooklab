import { z } from "zod";

const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());

// bcrypt only uses the first 72 bytes of a password.
const Password = z.string().min(8, "must be at least 8 characters").max(72);

const WorkspaceName = z.string().trim().min(1).max(100);

export const RegisterSchema = z.object({
  email: Email,
  password: Password,
  workspaceName: WorkspaceName.optional(),
});
export type RegisterInput = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: Email,
  password: z.string().min(1).max(72),
});
export type LoginInput = z.infer<typeof LoginSchema>;

/** Body form of /auth/refresh and /auth/logout for non-browser clients. */
export const RefreshTokenSchema = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshTokenInput = z.infer<typeof RefreshTokenSchema>;

export const CreateWorkspaceSchema = z.object({
  name: WorkspaceName,
});
export type CreateWorkspaceInput = z.infer<typeof CreateWorkspaceSchema>;
