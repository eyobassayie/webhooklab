import type { MembershipRole } from "@webhooklab/db";

declare global {
  namespace Express {
    interface Request {
      /** Set by `authenticate`. */
      auth?: { userId: string };
      /** Set by `requireWorkspace`: the workspace the caller is a member of. */
      workspace?: { id: string; role: MembershipRole };
    }
  }
}

export {};
