import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Inbox, Plus, RefreshCw, Trash2, Waypoints } from "lucide-react";
import { CreateEndpointSchema } from "@webhooklab/shared";
import { Badge } from "../components/badges";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../components/states";
import { useToast } from "../components/Toast";
import { Button, Card, CopyField, Field, Input, Mono, PageHeader, Toggle } from "../components/ui";
import { useLiveRefetch } from "../context/realtime";
import { useApi } from "../hooks/useApi";
import { ApiError, api, errorMessage } from "../lib/api";
import { formatDateTime, fromLocalInput, issuesToFieldErrors } from "../lib/format";
import type { Endpoint } from "../lib/types";

const isExpired = (e: Endpoint) => !!e.expiresAt && new Date(e.expiresAt) <= new Date();

function CreateEndpointDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (e: Endpoint) => void }) {
  const [name, setName] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input = { name, ...(expiresAt ? { expiresAt: fromLocalInput(expiresAt) } : {}) };
    const parsed = CreateEndpointSchema.safeParse(input);
    if (!parsed.success) return setErrors(issuesToFieldErrors(parsed.error.issues));
    setSaving(true);
    try {
      const created = await api.post<Endpoint>("/endpoints", input);
      onCreated(created);
      setName("");
      setExpiresAt("");
      setErrors({});
      onClose();
    } catch (err) {
      setErrors(err instanceof ApiError && err.code === "VALIDATION_ERROR" ? err.fieldErrors() : { form: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title="Create endpoint" description="You'll get a unique, unguessable URL that captures any request sent to it.">
      <form onSubmit={submit} className="space-y-4" noValidate>
        {errors.form && <InlineError>{errors.form}</InlineError>}
        <Field label="Name" error={errors.name} htmlFor="ep-name">
          <Input id="ep-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Stripe (staging)" maxLength={100} />
        </Field>
        <Field label="Expires (optional)" error={errors.expiresAt} hint="After this time the URL answers 410 Gone." htmlFor="ep-expires">
          <Input id="ep-expires" type="datetime-local" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={saving}>
            Create endpoint
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function EndpointsPage() {
  const toast = useToast();
  const endpoints = useApi(() => api.get<Endpoint[]>("/endpoints"), []);
  useLiveRefetch(["event.received"], () => void endpoints.reload({ silent: true }), 1_000);
  const [creating, setCreating] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "rotate" | "delete"; endpoint: Endpoint } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const replace = (updated: Endpoint) =>
    endpoints.setData((list) => list?.map((e) => (e.id === updated.id ? { ...e, ...updated, eventCount: e.eventCount } : e)));

  const toggle = async (endpoint: Endpoint, active: boolean) => {
    setBusy(endpoint.id);
    try {
      replace(await api.patch<Endpoint>(`/endpoints/${endpoint.id}`, { active }));
      toast.success(`${endpoint.name} ${active ? "resumed" : "paused"}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    const { kind, endpoint } = confirm;
    setBusy(endpoint.id);
    try {
      if (kind === "rotate") {
        replace(await api.post<Endpoint>(`/endpoints/${endpoint.id}/rotate-token`));
        toast.success("New URL issued. The old one stopped working.");
      } else {
        await api.delete(`/endpoints/${endpoint.id}`);
        endpoints.setData((list) => list?.filter((e) => e.id !== endpoint.id));
        toast.success(`Deleted ${endpoint.name}`);
      }
      setConfirm(null);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <PageHeader
        title="Endpoints"
        description="Public URLs that capture incoming webhooks byte-for-byte."
        actions={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
            New endpoint
          </Button>
        }
      />
      <div className="p-6">
        <Card className="overflow-hidden">
          {endpoints.loading && !endpoints.data ? (
            <LoadingState />
          ) : endpoints.error ? (
            <ErrorState error={endpoints.error} onRetry={() => void endpoints.reload()} />
          ) : !endpoints.data?.length ? (
            <EmptyState
              icon={<Waypoints className="size-5" />}
              title="No endpoints yet"
              description="Create one and point any webhook provider at its URL."
              action={
                <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>
                  New endpoint
                </Button>
              }
            />
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-800 text-xs uppercase tracking-wide text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Name</th>
                  <th className="px-4 py-2.5 font-medium">Ingestion URL</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 text-right font-medium">Events</th>
                  <th className="px-4 py-2.5 font-medium">Created</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {endpoints.data.map((endpoint) => (
                  <tr key={endpoint.id} className="hover:bg-zinc-900/40" data-testid="endpoint-row">
                    <td className="px-4 py-3 font-medium text-zinc-200">{endpoint.name}</td>
                    <td className="max-w-md px-4 py-3">
                      <CopyField value={endpoint.url} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Toggle
                          checked={endpoint.active}
                          disabled={busy === endpoint.id}
                          onChange={(next) => void toggle(endpoint, next)}
                          label={endpoint.active ? `Pause ${endpoint.name}` : `Resume ${endpoint.name}`}
                        />
                        {isExpired(endpoint) ? (
                          <Badge color="rose">Expired</Badge>
                        ) : endpoint.active ? (
                          <Badge color="emerald">Active</Badge>
                        ) : (
                          <Badge color="amber">Paused</Badge>
                        )}
                      </div>
                      {endpoint.expiresAt && !isExpired(endpoint) && <p className="mt-1 text-xs text-zinc-500">expires {formatDateTime(endpoint.expiresAt)}</p>}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Mono className="text-zinc-300">{endpoint.eventCount ?? 0}</Mono>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-zinc-500">{formatDateTime(endpoint.createdAt)}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        <Link to={`/events?endpointId=${endpoint.id}`}>
                          <Button size="sm" variant="ghost" icon={<Inbox className="size-3.5" />}>
                            Events
                          </Button>
                        </Link>
                        <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => setConfirm({ kind: "rotate", endpoint })}>
                          Rotate
                        </Button>
                        <Button size="sm" variant="ghost" className="hover:text-rose-300" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirm({ kind: "delete", endpoint })} aria-label={`Delete ${endpoint.name}`} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <CreateEndpointDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(created) => {
          endpoints.setData((list) => [created, ...(list ?? [])]);
          toast.success(`Created ${created.name}`);
        }}
      />
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
        loading={busy !== null}
        danger={confirm?.kind === "delete"}
        title={confirm?.kind === "rotate" ? "Rotate public URL?" : "Delete endpoint?"}
        confirmLabel={confirm?.kind === "rotate" ? "Rotate URL" : "Delete"}
        description={
          confirm?.kind === "rotate" ? (
            <>
              <span className="text-zinc-300">{confirm.endpoint.name}</span> gets a new URL. The current URL stops working <b>immediately</b>; update your providers.
            </>
          ) : (
            <>
              This deletes <span className="text-zinc-300">{confirm?.endpoint.name}</span> and all its captured events and deliveries. This can't be undone.
            </>
          )
        }
      />
    </div>
  );
}
