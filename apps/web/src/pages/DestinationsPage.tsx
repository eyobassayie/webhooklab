import { useState, type FormEvent } from "react";
import { KeyRound, Plus, Send, ShieldAlert, Trash2 } from "lucide-react";
import { CreateDestinationSchema } from "@webhooklab/shared";
import { Badge } from "../components/badges";
import { ConfirmDialog, Dialog } from "../components/Dialog";
import { EmptyState, ErrorState, InlineError, LoadingState } from "../components/states";
import { useToast } from "../components/Toast";
import { Button, Card, CopyButton, CopyField, Field, Input, Mono, PageHeader, Toggle } from "../components/ui";
import { useApi } from "../hooks/useApi";
import { ApiError, api, errorMessage } from "../lib/api";
import { formatDateTime, issuesToFieldErrors } from "../lib/format";
import type { Destination, DestinationWithSecret } from "../lib/types";

/** Shows a signing secret exactly once; must be acknowledged before closing. */
function SecretRevealModal({ reveal, onClose }: { reveal: { name: string; secret: string; rotated: boolean } | null; onClose: () => void }) {
  const [stored, setStored] = useState(false);
  if (!reveal) return null;
  const close = () => {
    setStored(false);
    onClose();
  };
  return (
    <Dialog
      open
      dismissible={false}
      onClose={close}
      width="max-w-lg"
      title={reveal.rotated ? "New signing secret" : "Destination created"}
      description={<>Signing secret for <span className="text-zinc-300">{reveal.name}</span>. Use it to verify the X-WebhookLab-Signature header.</>}
      footer={
        <Button variant="primary" disabled={!stored} onClick={close} data-autofocus>
          Done
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="flex items-center gap-2 rounded-md border border-zinc-800 bg-zinc-950 p-3">
          <Mono className="min-w-0 flex-1 select-all break-all text-emerald-300" title="Signing secret">
            <span data-testid="revealed-secret">{reveal.secret}</span>
          </Mono>
          <CopyButton value={reveal.secret} label="Copy" />
        </div>
        <div className="flex gap-2 rounded-md border border-amber-900/60 bg-amber-950/30 px-3 py-2 text-sm text-amber-200">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <p>
            This secret <b>won't be shown again</b>. It's stored encrypted and can't be retrieved{reveal.rotated ? "; the previous secret no longer signs deliveries" : ""}. If you lose it, rotate it.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={stored} onChange={(e) => setStored(e.target.checked)} className="size-4 accent-emerald-500" />
          I've stored this secret somewhere safe
        </label>
      </div>
    </Dialog>
  );
}

function CreateDestinationForm({ onCreated }: { onCreated: (d: DestinationWithSecret) => void }) {
  const [form, setForm] = useState({ name: "", url: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [blocked, setBlocked] = useState<string>();
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBlocked(undefined);
    const parsed = CreateDestinationSchema.safeParse(form);
    if (!parsed.success) return setErrors(issuesToFieldErrors(parsed.error.issues));
    setErrors({});
    setSaving(true);
    try {
      onCreated(await api.post<DestinationWithSecret>("/destinations", parsed.data));
      setForm({ name: "", url: "" });
    } catch (err) {
      if (err instanceof ApiError && (err.code === "SSRF_BLOCKED" || err.code === "DNS_RESOLUTION_FAILED")) setBlocked(err.message);
      else if (err instanceof ApiError && err.code === "VALIDATION_ERROR") setErrors(err.fieldErrors());
      else setErrors({ form: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4 p-4" noValidate>
        <div className="flex items-center gap-2">
          <Plus className="size-4 text-zinc-500" />
          <h2 className="text-sm font-medium text-zinc-200">New destination</h2>
        </div>
        {blocked && (
          <div className="rounded-md border border-rose-900/60 bg-rose-950/30 px-3 py-2.5 text-sm" role="alert" data-testid="ssrf-error">
            <p className="flex items-center gap-2 font-medium text-rose-300">
              <ShieldAlert className="size-4" /> Blocked for security
            </p>
            <p className="mt-1 text-rose-200/90">{blocked}</p>
            <p className="mt-1.5 text-xs text-zinc-400">
              Destinations must be publicly reachable. Private, loopback, link-local and cloud-metadata addresses (e.g. localhost, 10.x, 192.168.x, 169.254.169.254) are refused to prevent SSRF.
            </p>
          </div>
        )}
        {errors.form && <InlineError>{errors.form}</InlineError>}
        <div className="grid gap-3 md:grid-cols-[14rem_1fr_auto] md:items-start">
          <Field label="Name" error={errors.name} htmlFor="dest-name">
            <Input id="dest-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Orders service" />
          </Field>
          <Field label="URL" error={errors.url} htmlFor="dest-url">
            <Input id="dest-url" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://api.example.com/webhooks" className="font-mono" />
          </Field>
          <div className="md:pt-[1.375rem]">
            <Button type="submit" variant="primary" loading={saving}>
              Create
            </Button>
          </div>
        </div>
        <p className="text-xs text-zinc-500">A signing secret (whsec_…) is generated and shown once.</p>
      </form>
    </Card>
  );
}

export function DestinationsPage() {
  const toast = useToast();
  const destinations = useApi(() => api.get<Destination[]>("/destinations"), []);
  const [reveal, setReveal] = useState<{ name: string; secret: string; rotated: boolean } | null>(null);
  const [confirm, setConfirm] = useState<{ kind: "rotate" | "delete"; destination: Destination } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const strip = ({ secret: _secret, ...d }: DestinationWithSecret): Destination => d;
  const replace = (updated: Destination) => destinations.setData((list) => list?.map((d) => (d.id === updated.id ? updated : d)));

  const toggle = async (d: Destination, active: boolean) => {
    setBusy(d.id);
    try {
      replace(await api.patch<Destination>(`/destinations/${d.id}`, { active }));
      toast.success(`${d.name} ${active ? "enabled" : "disabled"}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    const { kind, destination } = confirm;
    setBusy(destination.id);
    try {
      if (kind === "rotate") {
        const rotated = await api.post<DestinationWithSecret>(`/destinations/${destination.id}/rotate-secret`);
        replace(strip(rotated));
        setReveal({ name: rotated.name, secret: rotated.secret, rotated: true });
      } else {
        await api.delete(`/destinations/${destination.id}`);
        destinations.setData((list) => list?.filter((d) => d.id !== destination.id));
        toast.success(`Deleted ${destination.name}`);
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
      <PageHeader title="Destinations" description="Where captured events are forwarded, signed with HMAC-SHA256." />
      <div className="space-y-6 p-6">
        <CreateDestinationForm
          onCreated={(created) => {
            destinations.setData((list) => [strip(created), ...(list ?? [])]);
            setReveal({ name: created.name, secret: created.secret, rotated: false });
          }}
        />
        <Card className="overflow-hidden">
          {destinations.loading && !destinations.data ? (
            <LoadingState />
          ) : destinations.error ? (
            <ErrorState error={destinations.error} onRetry={() => void destinations.reload()} />
          ) : !destinations.data?.length ? (
            <EmptyState icon={<Send className="size-5" />} title="No destinations" description="New events are delivered to every active destination." />
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="border-b border-zinc-800 text-xs uppercase tracking-wide text-zinc-500">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Name</th>
                  <th className="px-4 py-2.5 font-medium">URL</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Created</th>
                  <th className="px-4 py-2.5" />
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {destinations.data.map((d) => (
                  <tr key={d.id} className="hover:bg-zinc-900/40" data-testid="destination-row">
                    <td className="px-4 py-3 font-medium text-zinc-200">{d.name}</td>
                    <td className="max-w-md px-4 py-3">
                      <CopyField value={d.url} />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <Toggle checked={d.active} disabled={busy === d.id} onChange={(next) => void toggle(d, next)} label={d.active ? `Disable ${d.name}` : `Enable ${d.name}`} />
                        {d.active ? <Badge color="emerald">Active</Badge> : <Badge>Disabled</Badge>}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-zinc-500">{formatDateTime(d.createdAt)}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" icon={<KeyRound className="size-3.5" />} onClick={() => setConfirm({ kind: "rotate", destination: d })}>
                          Rotate secret
                        </Button>
                        <Button size="sm" variant="ghost" className="hover:text-rose-300" icon={<Trash2 className="size-3.5" />} onClick={() => setConfirm({ kind: "delete", destination: d })} aria-label={`Delete ${d.name}`} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      </div>

      <SecretRevealModal reveal={reveal} onClose={() => setReveal(null)} />
      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => void runConfirm()}
        loading={busy !== null}
        danger={confirm?.kind === "delete"}
        title={confirm?.kind === "rotate" ? "Rotate signing secret?" : "Delete destination?"}
        confirmLabel={confirm?.kind === "rotate" ? "Rotate secret" : "Delete"}
        description={
          confirm?.kind === "rotate" ? (
            <>Deliveries to <span className="text-zinc-300">{confirm.destination.name}</span> will be signed with a new secret immediately. Update your receiver to verify with it.</>
          ) : (
            <>This deletes <span className="text-zinc-300">{confirm?.destination.name}</span> and its delivery history.</>
          )
        }
      />
    </div>
  );
}
