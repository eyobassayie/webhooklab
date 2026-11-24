import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Inbox, RotateCcw, Search, Trash2 } from "lucide-react";
import { INGEST_METHODS } from "@webhooklab/shared";
import { Badge, MethodBadge } from "../components/badges";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { HeaderViewer } from "../components/HeaderViewer";
import { JsonViewer, RawViewer } from "../components/JsonViewer";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../components/states";
import { useToast } from "../components/Toast";
import { Button, CopyField, Field, Input, Mono, Pagination, Select, Tabs } from "../components/ui";
import { useLiveRefetch } from "../context/realtime";
import { useApi } from "../hooks/useApi";
import { api, errorMessage } from "../lib/api";
import { cn } from "../lib/cn";
import { formatBytes, formatDateTime, shortId, timeAgo } from "../lib/format";
import type { Delivery, Destination, Endpoint, EventDetail, EventSummary } from "../lib/types";

const PAGE_SIZE = 25;

function useDebounced<T>(value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

function ReplayDialog({ event, open, onClose }: { event: EventDetail; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const destinations = useApi(() => api.get<Destination[]>("/destinations"), []);
  const active = (destinations.data ?? []).filter((d) => d.active);
  const [target, setTarget] = useState<string>("all");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();

  const replay = async () => {
    setSending(true);
    setError(undefined);
    try {
      const created = await api.post<Delivery[]>(`/events/${event.id}/replay`, target === "all" ? {} : { destinationId: target });
      toast.success(
        <>
          Replay queued to {created.length} destination{created.length === 1 ? "" : "s"}.{" "}
          <Link className="underline" to={created.length === 1 ? `/deliveries?delivery=${created[0]!.id}` : "/deliveries"}>
            View
          </Link>
        </>,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Replay event"
      description={
        <>
          Re-send event <Mono>{shortId(event.id)}</Mono> (exact original bytes, freshly signed) through the delivery pipeline.
        </>
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={sending} disabled={active.length === 0} onClick={() => void replay()} icon={<RotateCcw className="size-3.5" />}>
            Replay
          </Button>
        </>
      }
    >
      {destinations.loading ? (
        <LoadingState />
      ) : active.length === 0 ? (
        <EmptyState
          title="No active destinations"
          description="Add a destination to forward events to."
          action={
            <Link to="/destinations">
              <Button size="sm">Add destination</Button>
            </Link>
          }
        />
      ) : (
        <div className="space-y-3">
          {error && <InlineError>{error}</InlineError>}
          <Field label="Send to" htmlFor="replay-target">
            <Select id="replay-target" value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="all">All active destinations ({active.length})</option>
              {active.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}: {d.url}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
    </Dialog>
  );
}

type Tab = "json" | "raw" | "headers" | "query";

function EventInspector({ id, onDeleted }: { id: string; onDeleted: () => void }) {
  const toast = useToast();
  const event = useApi(() => api.get<EventDetail>(`/events/${id}`), [id]);
  const [tab, setTab] = useState<Tab>("json");
  const [replaying, setReplaying] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (event.data) setTab(event.data.body.json.valid ? "json" : "raw");
  }, [event.data?.id]);

  if (event.loading && !event.data) return <LoadingState />;
  if (event.error) return <ErrorState error={event.error} onRetry={() => void event.reload()} />;
  const e = event.data;
  if (!e) return null;

  const meta: [string, React.ReactNode][] = [
    ["Method", <MethodBadge method={e.method} />],
    ["Source IP", <Mono className="text-zinc-300">{e.sourceIp ?? "—"}</Mono>],
    ["Content-Type", <Mono className="text-zinc-300">{e.contentType ?? "—"}</Mono>],
    ["Byte size", <Mono className="text-zinc-300">{formatBytes(e.body.byteSize)} <span className="text-zinc-600">({e.body.byteSize} B)</span></Mono>],
    ["Received", <span className="text-zinc-300">{formatDateTime(e.receivedAt)}</span>],
    ["Event ID", <CopyField value={e.id} />],
  ];

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <MethodBadge method={e.method} />
          <Mono className="truncate text-zinc-300">{e.id}</Mono>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="primary" icon={<RotateCcw className="size-3.5" />} onClick={() => setReplaying(true)}>
            Replay event
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(true)} aria-label="Delete event" />
        </div>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto p-5">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 lg:grid-cols-3">
          {meta.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-zinc-500">{label}</dt>
              <dd className="mt-1 min-w-0 text-sm">{value}</dd>
            </div>
          ))}
        </dl>

        <div>
          <Tabs<Tab>
            value={tab}
            onChange={setTab}
            tabs={[
              { id: "json", label: "Formatted JSON" },
              { id: "raw", label: "Raw body" },
              { id: "headers", label: "Headers", count: Object.keys(e.headers).length },
              { id: "query", label: "Query params", count: Object.keys(e.query).length },
            ]}
          />
          <div className="pt-4">
            {tab === "json" &&
              (e.body.json.valid ? (
                <JsonViewer value={e.body.json.value} />
              ) : (
                <EmptyState title="Body isn't valid JSON" description="See the Raw body tab for the exact bytes." />
              ))}
            {tab === "raw" && (
              <div className="space-y-2">
                {!e.body.isUtf8 && (
                  <p className="text-xs text-amber-300">Binary body (not valid UTF-8). Showing base64 of the exact bytes.</p>
                )}
                <RawViewer text={e.body.isUtf8 ? e.body.text : e.body.base64} />
              </div>
            )}
            {tab === "headers" && <HeaderViewer entries={e.headers} empty="No headers" />}
            {tab === "query" && <HeaderViewer entries={e.query} empty="No query parameters" />}
          </div>
        </div>
      </div>

      <ReplayDialog event={e} open={replaying} onClose={() => setReplaying(false)} />
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        danger
        loading={busy}
        title="Delete event?"
        description="The captured request and its deliveries will be removed."
        confirmLabel="Delete"
        onConfirm={async () => {
          setBusy(true);
          try {
            await api.delete(`/events/${e.id}`);
            toast.success("Event deleted");
            setDeleting(false);
            onDeleted();
          } catch (err) {
            toast.error(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}

export function EventsPage() {
  const [params, setParams] = useSearchParams();
  const endpointId = params.get("endpointId") ?? "";
  const method = params.get("method") ?? "";
  const selected = params.get("event");
  const [search, setSearch] = useState(params.get("q") ?? "");
  const q = useDebounced(search.trim());
  const [page, setPage] = useState(1);

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    setParams(next, { replace: true });
  };

  useEffect(() => {
    setPage(1);
    if ((params.get("q") ?? "") !== q) update({ q: q || null });
  }, [q, endpointId, method]);

  const endpoints = useApi(() => api.get<Endpoint[]>("/endpoints"), []);
  const events = useApi(
    () => api.list<EventSummary>("/events", { endpointId, method, search: q, page, limit: PAGE_SIZE }),
    [endpointId, method, q, page],
  );
  // New events only change page 1; later pages would shift under the reader.
  useLiveRefetch(["event.received"], () => {
    if (page === 1) void events.reload({ silent: true });
  });

  const filtered = endpointId || method || q;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-800 px-5 py-3">
        <h1 className="mr-2 text-lg font-semibold text-zinc-100">Events</h1>
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-zinc-600" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search body, headers, content type…" className="pl-8" aria-label="Search events" />
        </div>
        <Select value={method} onChange={(e) => update({ method: e.target.value || null })} className="w-32 font-mono" aria-label="Filter by method">
          <option value="">All methods</option>
          {INGEST_METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </Select>
        <Select value={endpointId} onChange={(e) => update({ endpointId: e.target.value || null })} className="w-48" aria-label="Filter by endpoint">
          <option value="">All endpoints</option>
          {(endpoints.data ?? []).map((ep) => (
            <option key={ep.id} value={ep.id}>
              {ep.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(20rem,26rem)_1fr]">
        <div className="flex min-h-0 flex-col border-r border-zinc-800">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {events.loading && !events.data ? (
              <LoadingState />
            ) : events.error ? (
              <ErrorState error={events.error} onRetry={() => void events.reload()} />
            ) : !events.data?.data.length ? (
              <EmptyState
                icon={<Inbox className="size-5" />}
                title={filtered ? "No matching events" : "No events captured yet"}
                description={filtered ? "Try different filters." : "Send a request to one of your endpoint URLs."}
              />
            ) : (
              <ul className="divide-y divide-zinc-800/70" data-testid="event-list">
                {events.data.data.map((ev) => (
                  <li key={ev.id}>
                    <button
                      type="button"
                      onClick={() => update({ event: ev.id })}
                      className={cn(
                        "flex w-full items-start gap-3 px-4 py-3 text-left transition-colors",
                        selected === ev.id ? "bg-zinc-900" : "hover:bg-zinc-900/50",
                      )}
                    >
                      <MethodBadge method={ev.method} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm text-zinc-200">{ev.endpointName}</span>
                          <span className="ml-auto shrink-0 text-xs text-zinc-500" title={formatDateTime(ev.receivedAt)}>
                            {timeAgo(ev.receivedAt)}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-xs text-zinc-500">
                          <Mono className="text-xs">{shortId(ev.id)}</Mono>
                          <span>·</span>
                          <span className="truncate font-mono">{ev.contentType ?? "no content-type"}</span>
                          <Badge className="ml-auto" mono>
                            {formatBytes(ev.byteSize)}
                          </Badge>
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {events.data && events.data.meta.total > 0 && (
            <Pagination page={page} totalPages={events.data.meta.totalPages} total={events.data.meta.total} onChange={setPage} />
          )}
        </div>
        <div className="min-h-0 overflow-hidden">
          {selected ? (
            <EventInspector
              key={selected}
              id={selected}
              onDeleted={() => {
                update({ event: null });
                void events.reload({ silent: true });
              }}
            />
          ) : (
            <EmptyState icon={<Inbox className="size-5" />} title="Select an event" description="Inspect headers, query params and the exact body bytes." />
          )}
        </div>
      </div>
    </div>
  );
}
