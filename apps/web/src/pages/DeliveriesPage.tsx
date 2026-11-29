import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Ban, ChevronDown, History, RotateCw, Search } from "lucide-react";
import { DeliveryStatus as DeliveryStatusEnum, type DeliveryStatus } from "@webhooklab/shared";
import { DeliveryStatusBadge, HttpStatusBadge } from "../components/badges";
import { HeaderViewer } from "../components/HeaderViewer";
import { JsonViewer, RawViewer } from "../components/JsonViewer";
import { EmptyState, ErrorState, LoadingState } from "../components/states";
import { useToast } from "../components/Toast";
import { Button, CopyField, Input, Mono, Pagination, Select } from "../components/ui";
import { DELIVERY_LIVE_TYPES, useLiveEvent, useLiveRefetch } from "../context/realtime";
import { useApi } from "../hooks/useApi";
import { api, errorMessage } from "../lib/api";
import { cn } from "../lib/cn";
import { formatDateTime, formatDuration, shortId, timeAgo } from "../lib/format";
import type { Delivery, DeliveryAttempt } from "../lib/types";

const PAGE_SIZE = 25;
const RETRYABLE: DeliveryStatus[] = ["SUCCEEDED", "FAILED", "CANCELLED"];
const CANCELLABLE: DeliveryStatus[] = ["PENDING", "QUEUED", "RETRY_SCHEDULED"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ResponseBody({ body }: { body: string }) {
  const parsed = useMemo(() => {
    try {
      return { ok: true as const, value: JSON.parse(body) as unknown };
    } catch {
      return { ok: false as const };
    }
  }, [body]);
  return parsed.ok ? <JsonViewer value={parsed.value} maxHeight="16rem" /> : <RawViewer text={body} maxHeight="16rem" />;
}

function AttemptTimeline({ attempts }: { attempts: DeliveryAttempt[] }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(attempts.at(-1) ? [attempts.at(-1)!.id] : []));
  if (attempts.length === 0) return <p className="text-sm text-zinc-500">No attempts yet.</p>;
  return (
    <ol className="relative space-y-2 border-l border-zinc-800 pl-4" data-testid="attempt-timeline">
      {attempts.map((a) => {
        const ok = a.responseStatus !== null && a.responseStatus >= 200 && a.responseStatus < 300;
        const expanded = open.has(a.id);
        return (
          <li key={a.id} className="relative">
            <span className={cn("absolute -left-[1.3rem] top-3 size-2 rounded-full ring-4 ring-zinc-950", ok ? "bg-emerald-400" : "bg-rose-400")} />
            <div className="rounded-md border border-zinc-800 bg-zinc-900/30">
              <button
                type="button"
                onClick={() =>
                  setOpen((s) => {
                    const next = new Set(s);
                    if (next.has(a.id)) next.delete(a.id);
                    else next.add(a.id);
                    return next;
                  })
                }
                className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm"
                aria-expanded={expanded}
              >
                <span className="font-medium text-zinc-200">Attempt #{a.attemptNumber}</span>
                <HttpStatusBadge status={a.responseStatus} />
                <Mono className="text-xs text-zinc-500">{formatDuration(a.durationMs)}</Mono>
                {a.errorMessage && !ok && <span className="min-w-0 flex-1 truncate text-xs text-rose-300">{a.errorMessage}</span>}
                <span className="ml-auto shrink-0 text-xs text-zinc-500">{formatDateTime(a.startedAt)}</span>
                <ChevronDown className={cn("size-4 shrink-0 text-zinc-500 transition-transform", expanded && "rotate-180")} />
              </button>
              {expanded && (
                <div className="space-y-3 border-t border-zinc-800 p-3">
                  {a.errorMessage && (
                    <div>
                      <p className="mb-1 text-xs text-zinc-500">Error</p>
                      <Mono className="text-rose-300">{a.errorMessage}</Mono>
                    </div>
                  )}
                  <div>
                    <p className="mb-1 text-xs text-zinc-500">Response headers</p>
                    <HeaderViewer entries={a.responseHeaders} empty="No response (request didn't complete)" />
                  </div>
                  <div>
                    <p className="mb-1 text-xs text-zinc-500">Response body {a.responseBody && a.responseBody.length >= 2048 && "(truncated to 2048 chars)"}</p>
                    {a.responseBody ? <ResponseBody body={a.responseBody} /> : <p className="text-sm text-zinc-500">Empty</p>}
                  </div>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function DeliveryDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const toast = useToast();
  const delivery = useApi(() => api.get<Delivery>(`/deliveries/${id}`), [id]);
  const attempts = useApi(() => api.get<DeliveryAttempt[]>(`/deliveries/${id}/attempts`), [id]);
  const [acting, setActing] = useState<"retry" | "cancel" | null>(null);

  useLiveEvent(DELIVERY_LIVE_TYPES, (_type, payload) => {
    if ((payload as { deliveryId?: string }).deliveryId !== id) return;
    void delivery.reload({ silent: true });
    void attempts.reload({ silent: true });
  });

  if (delivery.loading && !delivery.data) return <LoadingState />;
  if (delivery.error) return <ErrorState error={delivery.error} onRetry={() => void delivery.reload()} />;
  const d = delivery.data;
  if (!d) return null;

  const act = async (kind: "retry" | "cancel") => {
    if (acting) return; // client-side double-click guard (the API also refuses)
    setActing(kind);
    try {
      const updated = await api.post<Delivery>(`/deliveries/${d.id}/${kind}`);
      delivery.setData((prev) => (prev ? { ...prev, ...updated } : prev));
      toast.success(kind === "retry" ? "Retry queued" : "Delivery cancelled");
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
      void delivery.reload({ silent: true });
    } finally {
      setActing(null);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <span data-testid="delivery-status" data-status={d.status}>
            <DeliveryStatusBadge status={d.status} />
          </span>
          <Mono className="truncate text-zinc-300">{d.id}</Mono>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" icon={<RotateCw className="size-3.5" />} disabled={!RETRYABLE.includes(d.status)} loading={acting === "retry"} onClick={() => void act("retry")}>
            Retry
          </Button>
          <Button size="sm" variant="danger" icon={<Ban className="size-3.5" />} disabled={!CANCELLABLE.includes(d.status)} loading={acting === "cancel"} onClick={() => void act("cancel")}>
            Cancel
          </Button>
        </div>
      </div>
      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        <section>
          <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Identifiers</h3>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3">
            <div className="min-w-0">
              <dt className="text-xs text-zinc-500">Delivery ID</dt>
              <dd className="mt-1"><CopyField value={d.id} /></dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-zinc-500">Event ID</dt>
              <dd className="mt-1 flex items-center gap-1">
                <CopyField value={d.eventId} />
                <Link to={`/events?event=${d.eventId}`} className="text-xs text-sky-400 hover:underline">open</Link>
              </dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-zinc-500">Destination ID</dt>
              <dd className="mt-1"><CopyField value={d.destinationId} /></dd>
            </div>
          </dl>
        </section>
        <section className="grid gap-6 sm:grid-cols-2">
          <div>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Status</h3>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Status</dt><dd><DeliveryStatusBadge status={d.status} /></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Attempts</dt><dd><Mono>{d.attemptCount}</Mono></dd></div>
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Last HTTP status</dt><dd><HttpStatusBadge status={d.lastAttempt?.responseStatus} /></dd></div>
              <div className="flex justify-between gap-4">
                <dt className="text-zinc-500">Destination</dt>
                <dd className="min-w-0 truncate text-right">
                  <span className="text-zinc-200">{d.destination.name}</span>
                  <Mono className="block truncate text-xs text-zinc-500">{d.destination.url}</Mono>
                </dd>
              </div>
            </dl>
          </div>
          <div>
            <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-zinc-500">Timestamps</h3>
            <dl className="space-y-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Event received</dt><dd className="text-zinc-300">{formatDateTime(d.event.receivedAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Created</dt><dd className="text-zinc-300">{formatDateTime(d.createdAt)}</dd></div>
              <div className="flex justify-between gap-4"><dt className="text-zinc-500">Last updated</dt><dd className="text-zinc-300">{formatDateTime(d.updatedAt)}</dd></div>
            </dl>
          </div>
        </section>
        <section>
          <h3 className="mb-3 text-xs font-medium uppercase tracking-wide text-zinc-500">Attempt timeline</h3>
          {attempts.loading && !attempts.data ? (
            <LoadingState />
          ) : attempts.error ? (
            <ErrorState error={attempts.error} onRetry={() => void attempts.reload()} />
          ) : (
            <AttemptTimeline key={attempts.data?.length} attempts={attempts.data ?? []} />
          )}
        </section>
      </div>
    </div>
  );
}

export function DeliveriesPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") ?? "";
  const selected = params.get("delivery");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => setPage(1), [status]);

  const deliveries = useApi(() => api.list<Delivery>("/deliveries", { status, page, limit: PAGE_SIZE }), [status, page]);
  useLiveRefetch(DELIVERY_LIVE_TYPES, () => void deliveries.reload({ silent: true }), 500);

  const term = search.trim().toLowerCase();
  const rows = (deliveries.data?.data ?? []).filter(
    (d) => !term || [d.id, d.eventId, d.destinationId, d.destination.name, d.destination.url].some((v) => v.toLowerCase().includes(term)),
  );

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-800 px-5 py-3">
        <h1 className="mr-2 text-lg font-semibold text-zinc-100">Delivery history</h1>
        <form
          className="relative min-w-56 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            // A full UUID jumps straight to that delivery, even if it's on another page.
            if (UUID.test(search.trim())) update({ delivery: search.trim().toLowerCase() });
          }}
        >
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-zinc-600" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Filter by ID or destination · paste a delivery ID + Enter" className="pl-8" aria-label="Search deliveries" />
        </form>
        <Select value={status} onChange={(e) => update({ status: e.target.value || null })} className="w-44" aria-label="Filter by status">
          <option value="">All statuses</option>
          {DeliveryStatusEnum.options.map((s) => (
            <option key={s} value={s}>
              {s.replace("_", " ").toLowerCase()}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(20rem,26rem)_1fr]">
        <div className="flex min-h-0 flex-col border-r border-zinc-800">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {deliveries.loading && !deliveries.data ? (
              <LoadingState />
            ) : deliveries.error ? (
              <ErrorState error={deliveries.error} onRetry={() => void deliveries.reload()} />
            ) : rows.length === 0 ? (
              <EmptyState
                icon={<History className="size-5" />}
                title={status || term ? "No matching deliveries" : "No deliveries yet"}
                description={status || term ? "Try a different filter." : "Events are delivered to your active destinations."}
              />
            ) : (
              <ul className="divide-y divide-zinc-800/70" data-testid="delivery-list">
                {rows.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => update({ delivery: d.id })}
                      className={cn("w-full px-4 py-3 text-left transition-colors", selected === d.id ? "bg-zinc-900" : "hover:bg-zinc-900/50")}
                    >
                      <div className="flex items-center gap-2">
                        <DeliveryStatusBadge status={d.status} />
                        <Mono className="text-xs text-zinc-400">{shortId(d.id)}</Mono>
                        <span className="ml-auto text-xs text-zinc-500" title={formatDateTime(d.createdAt)}>
                          {timeAgo(d.createdAt)}
                        </span>
                      </div>
                      <div className="mt-1.5 flex items-center gap-2 text-xs text-zinc-500">
                        <span className="min-w-0 flex-1 truncate text-zinc-400">{d.destination.name}</span>
                        <span title="Attempts">
                          {d.attemptCount} attempt{d.attemptCount === 1 ? "" : "s"}
                        </span>
                        <HttpStatusBadge status={d.lastResponseStatus} />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {deliveries.data && deliveries.data.meta.total > 0 && (
            <Pagination page={page} totalPages={deliveries.data.meta.totalPages} total={deliveries.data.meta.total} onChange={setPage} />
          )}
        </div>
        <div className="min-h-0 overflow-hidden">
          {selected ? (
            <DeliveryDetail key={selected} id={selected} onChanged={() => void deliveries.reload({ silent: true })} />
          ) : (
            <EmptyState icon={<History className="size-5" />} title="Select a delivery" description="See every attempt with its status, timing, headers and response." />
          )}
        </div>
      </div>
    </div>
  );
}
