import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { LoginInput, RegisterInput } from "@webhooklab/shared";
import { ApiError, api, setActiveWorkspace, setSessionExpiredHandler } from "../lib/api";
import type { MeResponse, User, Workspace } from "../lib/types";

const STORAGE_KEY = "webhooklab.workspaceId";

interface SessionValue {
  status: "loading" | "authenticated" | "anonymous";
  user: User | null;
  workspaces: Workspace[];
  workspace: Workspace | null;
  login(input: LoginInput): Promise<void>;
  register(input: RegisterInput): Promise<void>;
  logout(): Promise<void>;
  switchWorkspace(id: string): void;
  createWorkspace(name: string): Promise<Workspace>;
}

const SessionContext = createContext<SessionValue | null>(null);

function pickWorkspace(workspaces: Workspace[], preferred: string | null): Workspace | null {
  return workspaces.find((w) => w.id === preferred) ?? workspaces[0] ?? null;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<SessionValue["status"]>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);

  const select = useCallback((id: string | null) => {
    // Set synchronously so requests made by the next render already carry it.
    setActiveWorkspace(id);
    if (id) localStorage.setItem(STORAGE_KEY, id);
    setWorkspaceId(id);
  }, []);

  const applyMe = useCallback(
    (me: MeResponse, preferred: string | null = localStorage.getItem(STORAGE_KEY)) => {
      setUser(me.user);
      setWorkspaces(me.workspaces);
      select(pickWorkspace(me.workspaces, preferred)?.id ?? null);
      setStatus("authenticated");
    },
    [select],
  );

  const reset = useCallback(() => {
    setUser(null);
    setWorkspaces([]);
    setActiveWorkspace(null);
    setWorkspaceId(null);
    setStatus("anonymous");
  }, []);

  useEffect(() => {
    setSessionExpiredHandler(reset);
    api
      .get<MeResponse>("/auth/me")
      .then((me) => applyMe(me))
      .catch(() => reset());
    return () => setSessionExpiredHandler(null);
  }, [applyMe, reset]);

  const value = useMemo<SessionValue>(
    () => ({
      status,
      user,
      workspaces,
      workspace: workspaces.find((w) => w.id === workspaceId) ?? null,
      async login(input) {
        await api.post("/auth/login", input, { noRefresh: true });
        applyMe(await api.get<MeResponse>("/auth/me"));
      },
      async register(input) {
        const res = await api.post<{ workspace: Workspace }>("/auth/register", input, { noRefresh: true });
        applyMe(await api.get<MeResponse>("/auth/me"), res.workspace.id);
      },
      async logout() {
        await api.post("/auth/logout").catch(() => undefined);
        reset();
      },
      switchWorkspace(id) {
        if (workspaces.some((w) => w.id === id)) select(id);
      },
      async createWorkspace(name) {
        const created = await api.post<Workspace>("/workspaces", { name });
        const me = await api.get<MeResponse>("/auth/me");
        applyMe(me, created.id);
        return created;
      },
    }),
    [status, user, workspaces, workspaceId, applyMe, reset, select],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside SessionProvider");
  return ctx;
}

/** Workspace-scoped pages render only once a workspace is selected. */
export function useWorkspace(): Workspace {
  const { workspace } = useSession();
  if (!workspace) throw new ApiError(400, "WORKSPACE_REQUIRED", "No workspace selected");
  return workspace;
}
