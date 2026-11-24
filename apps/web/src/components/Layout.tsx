import { useEffect, useRef, useState, type FormEvent } from "react";
import { NavLink, Outlet } from "react-router-dom";
import {
  Activity,
  Check,
  ChevronsUpDown,
  Inbox,
  LayoutDashboard,
  LogOut,
  Plus,
  Send,
  Settings,
  Waypoints,
  History,
} from "lucide-react";
import { CreateWorkspaceSchema } from "@webhooklab/shared";
import { useRealtime, type LiveStatus } from "../context/realtime";
import { useSession } from "../context/session";
import { errorMessage } from "../lib/api";
import { cn } from "../lib/cn";
import { Dialog } from "./Dialog";
import { useToast } from "./Toast";
import { Button, Field, Input } from "./ui";

const NAV = [
  { section: null, items: [{ to: "/", label: "Overview", icon: LayoutDashboard, end: true }] },
  {
    section: "Inspector",
    items: [
      { to: "/endpoints", label: "Endpoints", icon: Waypoints },
      { to: "/events", label: "Events", icon: Inbox },
    ],
  },
  {
    section: "Delivery",
    items: [
      { to: "/destinations", label: "Destinations", icon: Send },
      { to: "/deliveries", label: "Delivery History", icon: History },
    ],
  },
  { section: "Workspace", items: [{ to: "/settings", label: "Settings", icon: Settings }] },
];

export function CreateWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { createWorkspace } = useSession();
  const toast = useToast();
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = CreateWorkspaceSchema.safeParse({ name });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message);
    setSaving(true);
    try {
      const ws = await createWorkspace(parsed.data.name);
      toast.success(<>Switched to <b>{ws.name}</b></>);
      setName("");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Create workspace" description="Workspaces isolate endpoints, events and destinations.">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Name" error={error} htmlFor="ws-name">
          <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Acme production" maxLength={100} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Create workspace
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function WorkspaceSwitcher() {
  const { workspaces, workspace, switchWorkspace } = useSession();
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-zinc-900"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <div className="grid size-7 shrink-0 place-items-center rounded-md border border-zinc-800 bg-zinc-900 text-xs font-semibold text-emerald-400">
          {workspace?.name.slice(0, 1).toUpperCase() ?? "?"}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-zinc-100">{workspace?.name ?? "No workspace"}</p>
          <p className="text-[0.6875rem] uppercase tracking-wide text-zinc-500">{workspace?.role.toLowerCase()}</p>
        </div>
        <ChevronsUpDown className="size-4 text-zinc-500" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1 rounded-md border border-zinc-800 bg-zinc-950 p-1 shadow-2xl" role="listbox">
          <p className="px-2 py-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-zinc-500">Workspaces</p>
          <div className="max-h-64 overflow-y-auto">
            {workspaces.map((w) => (
              <button
                key={w.id}
                type="button"
                role="option"
                aria-selected={w.id === workspace?.id}
                onClick={() => {
                  switchWorkspace(w.id);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-zinc-300 hover:bg-zinc-900"
              >
                <span className="min-w-0 flex-1 truncate">{w.name}</span>
                {w.id === workspace?.id && <Check className="size-3.5 text-emerald-400" />}
              </button>
            ))}
          </div>
          <div className="mt-1 border-t border-zinc-800 pt-1">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setCreating(true);
              }}
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
            >
              <Plus className="size-3.5" /> New workspace
            </button>
          </div>
        </div>
      )}
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

const LIVE: Record<LiveStatus, { label: string; dot: string; text: string }> = {
  live: { label: "Live", dot: "bg-emerald-400", text: "text-emerald-300" },
  connecting: { label: "Connecting", dot: "bg-amber-400 animate-pulse", text: "text-amber-300" },
  offline: { label: "Offline", dot: "bg-rose-400", text: "text-rose-300" },
};

export function LiveIndicator() {
  const { status } = useRealtime();
  const { workspace } = useSession();
  const s = LIVE[status];
  return (
    <div
      className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-900/50 px-2.5 py-1.5 text-xs"
      title={status === "live" ? `Subscribed to workspace:${workspace?.id}` : "Real-time updates unavailable; data refreshes on reconnect"}
      data-testid="live-indicator"
      data-status={status}
    >
      <span className="relative flex size-2">
        {status === "live" && <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-50" />}
        <span className={cn("relative inline-flex size-2 rounded-full", s.dot)} />
      </span>
      <span className={cn("font-medium", s.text)}>{s.label}</span>
      <Activity className="ml-auto size-3.5 text-zinc-600" />
    </div>
  );
}

export function AppLayout() {
  const { user, logout, workspace } = useSession();
  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950">
        <div className="border-b border-zinc-800 p-2">
          <WorkspaceSwitcher />
        </div>
        <nav className="flex-1 space-y-4 overflow-y-auto p-2 pt-3">
          {NAV.map((group) => (
            <div key={group.section ?? "root"}>
              {group.section && <p className="px-2 pb-1 text-[0.6875rem] font-medium uppercase tracking-wider text-zinc-600">{group.section}</p>}
              <div className="space-y-0.5">
                {group.items.map(({ to, label, icon: Icon, ...rest }) => (
                  <NavLink
                    key={to}
                    to={to}
                    end={"end" in rest}
                    className={({ isActive }) =>
                      cn(
                        "flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors",
                        isActive ? "bg-zinc-900 text-zinc-100" : "text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200",
                      )
                    }
                  >
                    <Icon className="size-4" />
                    {label}
                  </NavLink>
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="space-y-2 border-t border-zinc-800 p-2">
          <LiveIndicator />
          <div className="flex items-center gap-2 px-1">
            <p className="min-w-0 flex-1 truncate text-xs text-zinc-500" title={user?.email}>
              {user?.email}
            </p>
            <button type="button" onClick={() => void logout()} className="rounded p-1 text-zinc-500 hover:bg-zinc-900 hover:text-zinc-200" title="Sign out" aria-label="Sign out">
              <LogOut className="size-4" />
            </button>
          </div>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-hidden">
        {/* Remount pages on workspace switch so nothing from the previous workspace lingers. */}
        <div key={workspace?.id} className="h-full overflow-y-auto">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
