import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CheckCircle2, Clock, Inbox, Radio, Send, XCircle, Zap } from "lucide-react";
import type { DeliveryEventPayload, EventReceivedPayload } from "@webhooklab/shared";
import { DeliveryStatusBadge, HttpStatusBadge, MethodBadge } from "../components/badges";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../components/states";
import { Button, Card, Field, Mono, PageHeader, Select, Textarea } from "../components/ui";
import { ALL_LIVE_TYPES, useLiveEvent, useLiveRefetch, type LiveEventType } from "../context/realtime";
import { useWorkspace } from "../context/session";
import { useApi } from "../hooks/useApi";
import { API_BASE, api } from "../lib/api";
import { formatBytes, shortId, timeAgo } from "../lib/format";
import type { Endpoint, EventSummary, WorkspaceStats } from "../lib/types";

function StatCard({ label, value, icon, accent, sub }: { label: string; value: number | undefined; icon: ReactNode; accent: string; sub?: ReactNode }) {
  return (
    <Card className="p-4">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</p>
        <span className={accent}>{icon}</span>
      </div>
      <p className="mt-3 font-mono text-2xl font-semibold tabular-nums text-zinc-100" data-testid={`stat-${label}`}>
        {value === undefined ? "—" : value.toLocaleString()}
      </p>
      {sub && <p className="mt-1 text-xs text-zinc-500">{sub}</p>}
    </Card>
  );
}

type FeedItem =
  | { key: string; at: string; kind: "event"; event: EventReceivedPayload; endpointName?: string }
  | { key: string; at: string; kind: "delivery"; type: LiveEventType; delivery: DeliveryEventPayload };

const DELIVERY_VERB: Partial<Record<LiveEventType, string>> = {
  "delivery.queued": "queued",
  "delivery.started": "started",
  "delivery.retrying": "will retry",
  "delivery.succeeded": "succeeded",
  "delivery.failed": "failed",
  "delivery.cancelled": "cancelled",
};

function ActivityFeed({ endpoints }: { endpoints: Map<string, Endpoint> }) {
  const recent = useApi(() => api.list<EventSummary>("/events", { limit: 8 }), []);
  const [live, setLive] = useState<FeedItem[]>([]);
  const [, tick] = useState(0);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 15_000); // keep "x ago" fresh
    return () => clearInterval(t);
  }, []);

  useLiveEvent(ALL_LIVE_TYPES, (type, payload) => {
    const item: FeedItem =
      type === "event.received"
        ? { key: `e-${(payload as EventReceivedPayload).id}`, at: new Date().toISOString(), kind: "event", event: payload as EventReceivedPayload }
        : {
            key: `d-${(payload as DeliveryEventPayload).deliveryId}-${type}-${Date.now()}`,
            at: new Date().toISOString(),
            kind: "delivery",
            type,
            delivery: payload as DeliveryEventPayload,
          };
    setLive((items) => [item, ...items].slice(0, 40));
  });

  const items = useMemo(() => {
    const seen = new Set(live.map((i) => i.key));
    const seeded: FeedItem[] = (recent.data?.data ?? [])
      .map((e) => ({
        key: `e-${e.id}`,
        at: e.receivedAt,
        kind: "event" as const,
        endpointName: e.endpointName,
        event: { id: e.id, endpointId: e.endpointId, method: e.method, contentType: e.contentType, byteSize: e.byteSize, receivedAt: e.receivedAt },
      }))
      .filter((i) => !seen.has(i.key));
    return [...live, ...seeded].slice(0, 40);
  }, [live, recent.data]);

  return (
    <Card className="flex min-h-80 flex-col">
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
        <Radio className="size-4 text-emerald-400" />
        <h2 className="text-sm font-medium text-zinc-200">Live activity</h2>
        <span className="ml-auto text-xs text-zinc-500">events &amp; deliveries, as they happen</span>
      </div>
      {recent.loading && !recent.data ? (
        <LoadingState />
      ) : items.length === 0 ? (
        <EmptyState icon={<Zap className="size-5" />} title="Waiting for webhooks" description="Send a test webhook or point a provider at one of your endpoints." />
      ) : (
        <ul className="divide-y divide-zinc-800/70 overflow-y-auto" data-testid="activity-feed">
          {items.map((item) => (
            <li key={item.key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              {item.kind === "event" ? (
                <>
                  <span className="w-28 shrink-0">
                    <MethodBadge method={item.event.method} />
                  </span>
                  <Link to={`/events?event=${item.event.id}`} className="min-w-0 flex-1 truncate text-zinc-300 hover:text-zinc-100">
                    Event received on <span className="text-zinc-100">{item.endpointName ?? endpoints.get(item.event.endpointId)?.name ?? "endpoint"}</span>
                    <span className="text-zinc-500"> · {formatBytes(item.event.byteSize)}</span>
                  </Link>
                  <Mono className="text-xs text-zinc-500">{shortId(item.event.id)}</Mono>
                </>
              ) : (
                <>
                  <span className="w-28 shrink-0">
                    <DeliveryStatusBadge status={item.delivery.status} />
                  </span>
                  <Link to={`/deliveries?delivery=${item.delivery.deliveryId}`} className="min-w-0 flex-1 truncate text-zinc-300 hover:text-zinc-100">
                    Delivery {DELIVERY_VERB[item.type] ?? item.type}
                    {item.delivery.attemptCount > 0 && <span className="text-zinc-500"> · attempt {item.delivery.attemptCount}</span>}
                  </Link>
                  <Mono className="text-xs text-zinc-500">{shortId(item.delivery.deliveryId)}</Mono>
                </>
              )}
              <span className="w-16 shrink-0 text-right text-xs text-zinc-500">{timeAgo(item.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const SAMPLE = JSON.stringify({ type: "order.created", data: { id: "ord_123", amount: 4200, currency: "usd" } }, null, 2);

function SendTestWebhook({ endpoints }: { endpoints: Endpoint[] }) {
  const active = endpoints.filter((e) => e.active && (!e.expiresAt || new Date(e.expiresAt) > new Date()));
  const [endpointId, setEndpointId] = useState("");
  const [method, setMethod] = useState("POST");
  const [body, setBody] = useState(SAMPLE);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ status: number; id?: string; error?: string }>();
  const selected = active.find((e) => e.id === endpointId) ?? active[0];

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected) return;
    setSending(true);
    setResult(undefined);
    try {
      // Same-origin /in path (proxied to the API), so no CORS is involved.
      const res = await fetch(`${API_BASE}/in/${selected.publicId}`, {
        method,
        // Same-origin fetches send cookies by default; the captured request would then
        // store the dashboard's access token in its headers.
        credentials: "omit",
        headers: { "Content-Type": "application/json", "X-WebhookLab-Test": "dashboard" },
        body,
      });
      const json = (await res.json().catch(() => null)) as { data?: { id: string }; error?: { message: string } } | null;
      setResult({ status: res.status, id: json?.data?.id, error: json?.error?.message });
    } catch (err) {
      setResult({ status: 0, error: (err as Error).message });
    } finally {
      setSending(false);
    }
  };

  return (
    <Card>
      <div className="flex items-center gap-2 border-b border-zinc-800 px-4 py-3">
        <Send className="size-4 text-sky-400" />
        <h2 className="text-sm font-medium text-zinc-200">Send test webhook</h2>
      </div>
      {active.length === 0 ? (
        <EmptyState
          title="No active endpoints"
          description="Create an endpoint to get an ingestion URL."
          action={
            <Link to="/endpoints">
              <Button size="sm">Go to endpoints</Button>
            </Link>
          }
        />
      ) : (
        <form onSubmit={send} className="space-y-3 p-4">
          <div className="grid grid-cols-[1fr_auto] gap-2">
            <Field label="Endpoint" htmlFor="test-endpoint">
              <Select id="test-endpoint" value={selected?.id} onChange={(e) => setEndpointId(e.target.value)}>
                {active.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Method" htmlFor="test-method">
              <Select id="test-method" value={method} onChange={(e) => setMethod(e.target.value)} className="w-28 font-mono">
                {["POST", "PUT", "PATCH"].map((m) => (
                  <option key={m}>{m}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="JSON body" htmlFor="test-body">
            <Textarea id="test-body" rows={7} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
          </Field>
          <div className="flex items-center gap-3">
            <Button type="submit" variant="primary" loading={sending} icon={<Send className="size-3.5" />}>
              Send
            </Button>
            {result && (
              <div className="flex min-w-0 items-center gap-2 text-sm" data-testid="test-webhook-result">
                <HttpStatusBadge status={result.status || null} />
                {result.id ? (
                  <Link to={`/events?event=${result.id}`} className="truncate text-zinc-300 hover:text-zinc-100">
                    Captured <Mono>{shortId(result.id)}</Mono>
                  </Link>
                ) : (
                  <span className="truncate text-rose-300">{result.error ?? "Failed"}</span>
                )}
              </div>
            )}
          </div>
          {selected && (
            <p className="truncate text-xs text-zinc-500">
              → <Mono>{selected.url}</Mono>
            </p>
          )}
        </form>
      )}
    </Card>
  );
}

export function OverviewPage() {
  const workspace = useWorkspace();
  const stats = useApi(() => api.get<WorkspaceStats>(`/workspaces/${workspace.id}/stats`), [workspace.id]);
  const endpoints = useApi(() => api.get<Endpoint[]>("/endpoints"), []);
  useLiveRefetch(ALL_LIVE_TYPES, () => void stats.reload({ silent: true }), 600);

  const byId = useMemo(() => new Map((endpoints.data ?? []).map((e) => [e.id, e])), [endpoints.data]);
  const s = stats.data;

  return (
    <div>
      <PageHeader title="Overview" description={<>Workspace <span className="text-zinc-300">{workspace.name}</span> at a glance.</>} />
      <div className="space-y-6 p-6">
        {stats.error ? (
          <Card>
            <ErrorState error={stats.error} onRetry={() => void stats.reload()} />
          </Card>
        ) : (
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <StatCard label="Total events" value={s?.incomingEvents} icon={<Inbox className="size-4" />} accent="text-zinc-400" sub={s && `${s.activeEndpoints} active endpoint${s.activeEndpoints === 1 ? "" : "s"}`} />
            <StatCard label="Succeeded" value={s?.succeededDeliveries} icon={<CheckCircle2 className="size-4" />} accent="text-emerald-400" sub={s && `${s.activeDestinations} active destination${s.activeDestinations === 1 ? "" : "s"}`} />
            <StatCard label="Failed" value={s?.failedDeliveries} icon={<XCircle className="size-4" />} accent="text-rose-400" sub="permanent or retries exhausted" />
            <StatCard label="Pending / active" value={s?.pendingDeliveries} icon={<Clock className="size-4" />} accent="text-amber-400" sub="queued, processing or retrying" />
          </div>
        )}
        <div className="grid gap-6 xl:grid-cols-[1fr_26rem]">
          <ActivityFeed endpoints={byId} />
          {endpoints.loading && !endpoints.data ? <Card><LoadingState /></Card> : endpoints.error ? <InlineError>Couldn't load endpoints.</InlineError> : <SendTestWebhook endpoints={endpoints.data ?? []} />}
        </div>
      </div>
    </div>
  );
}
