import type { DeliveryStatus } from "@webhooklab/shared";
import { cn } from "../lib/cn";

const tone = {
  emerald: "border-emerald-800/60 bg-emerald-950/50 text-emerald-300",
  amber: "border-amber-800/60 bg-amber-950/40 text-amber-300",
  blue: "border-sky-800/60 bg-sky-950/40 text-sky-300",
  violet: "border-violet-800/60 bg-violet-950/40 text-violet-300",
  rose: "border-rose-800/60 bg-rose-950/40 text-rose-300",
  zinc: "border-zinc-700 bg-zinc-800/60 text-zinc-400",
} as const;
export type Tone = keyof typeof tone;

export function Badge({ children, color = "zinc", mono, className }: { children: React.ReactNode; color?: Tone; mono?: boolean; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap rounded border px-1.5 py-0.5 text-[0.6875rem] font-medium leading-none",
        mono && "font-mono",
        tone[color],
        className,
      )}
    >
      {children}
    </span>
  );
}

const STATUS: Record<DeliveryStatus, { color: Tone; label: string; pulse?: boolean }> = {
  PENDING: { color: "amber", label: "Pending" },
  QUEUED: { color: "blue", label: "Queued" },
  PROCESSING: { color: "blue", label: "Processing", pulse: true },
  RETRY_SCHEDULED: { color: "amber", label: "Retry scheduled" },
  SUCCEEDED: { color: "emerald", label: "Succeeded" },
  FAILED: { color: "rose", label: "Failed" },
  CANCELLED: { color: "zinc", label: "Cancelled" },
};

export function DeliveryStatusBadge({ status }: { status: DeliveryStatus }) {
  const s = STATUS[status];
  return (
    <Badge color={s.color}>
      <span className={cn("size-1.5 rounded-full bg-current", s.pulse && "animate-pulse")} />
      {s.label}
    </Badge>
  );
}

export function httpTone(status: number | null | undefined): Tone {
  if (!status) return "zinc";
  if (status >= 200 && status < 300) return "emerald";
  if (status >= 300 && status < 400) return "blue";
  return "rose";
}

export function HttpStatusBadge({ status }: { status: number | null | undefined }) {
  return (
    <Badge color={httpTone(status)} mono>
      {status ?? "—"}
    </Badge>
  );
}

const METHOD_TONE: Record<string, Tone> = {
  GET: "blue",
  POST: "emerald",
  PUT: "amber",
  PATCH: "violet",
  DELETE: "rose",
};

export function MethodBadge({ method }: { method: string }) {
  return (
    <Badge color={METHOD_TONE[method] ?? "zinc"} mono className="w-14 justify-center">
      {method}
    </Badge>
  );
}
