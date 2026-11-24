import { useState } from "react";
import { BookOpen, Building2, Plus, User as UserIcon } from "lucide-react";
import { SIGNATURE_HEADERS } from "@webhooklab/shared";
import { CreateWorkspaceDialog } from "../components/Layout";
import { Button, Card, CopyField, Mono, PageHeader } from "../components/ui";
import { useSession, useWorkspace } from "../context/session";
import { formatDateTime } from "../lib/format";

const SNIPPET = `import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies a WebhookLab delivery. Pass the *raw* request body bytes:
 * re-serialized JSON will not match the signature.
 */
export function verifyWebhookLab(
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
  secret: string, // whsec_...
  toleranceSec = 300,
): boolean {
  const signature = String(headers["x-webhooklab-signature"] ?? "");
  const timestamp = Number(headers["x-webhooklab-timestamp"]);
  const match = /^sha256=([0-9a-f]{64})$/.exec(signature);
  if (!match || !Number.isInteger(timestamp)) return false;

  // Reject stale or replayed requests.
  if (Math.abs(Date.now() / 1000 - timestamp) > toleranceSec) return false;

  const expected = createHmac("sha256", secret)
    .update(\`\${timestamp}.\`)
    .update(rawBody)
    .digest();
  const given = Buffer.from(match[1], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// Express: keep the body raw for this route.
// app.post("/webhooks", express.raw({ type: "*/*" }), (req, res) => {
//   if (!verifyWebhookLab(req.body, req.headers, process.env.WEBHOOKLAB_SECRET!)) {
//     return res.status(401).end();
//   }
//   res.sendStatus(200);
// });
`;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] items-center gap-4 py-2.5">
      <dt className="text-sm text-zinc-500">{label}</dt>
      <dd className="min-w-0 text-sm text-zinc-200">{children}</dd>
    </div>
  );
}

export function SettingsPage() {
  const { user, workspaces } = useSession();
  const workspace = useWorkspace();
  const [creating, setCreating] = useState(false);

  return (
    <div>
      <PageHeader title="Workspace & developer guide" description="Account details, workspace identifiers and how to verify signatures." />
      <div className="grid gap-6 p-6 xl:grid-cols-2">
        <Card className="p-5">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-medium text-zinc-200">
            <UserIcon className="size-4 text-zinc-500" /> Account
          </h2>
          <dl className="divide-y divide-zinc-800/70">
            <Row label="Email">{user?.email}</Row>
            <Row label="User ID">{user && <CopyField value={user.id} />}</Row>
            <Row label="Member since">{formatDateTime(user?.createdAt)}</Row>
          </dl>
        </Card>

        <Card className="p-5">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-medium text-zinc-200">
              <Building2 className="size-4 text-zinc-500" /> Workspace
            </h2>
            <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>
              New workspace
            </Button>
          </div>
          <dl className="divide-y divide-zinc-800/70">
            <Row label="Name">{workspace.name}</Row>
            <Row label="Workspace ID"><CopyField value={workspace.id} /></Row>
            <Row label="Your role"><Mono className="text-zinc-300">{workspace.role}</Mono></Row>
            <Row label="Workspaces">{workspaces.length}</Row>
          </dl>
          <p className="mt-3 text-xs text-zinc-500">
            API clients send this ID as the <Mono className="text-zinc-400">x-workspace-id</Mono> header.
          </p>
        </Card>

        <Card className="p-5 xl:col-span-2">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-medium text-zinc-200">
            <BookOpen className="size-4 text-zinc-500" /> Verifying deliveries (Node.js / TypeScript)
          </h2>
          <p className="mb-4 text-sm text-zinc-500">
            Every delivery is signed with your destination's secret: <Mono className="text-zinc-300">sha256=</Mono> + hex HMAC-SHA256 of{" "}
            <Mono className="text-zinc-300">{"`${timestamp}.`"}</Mono> followed by the raw body bytes.
          </p>
          <div className="mb-4 overflow-hidden rounded-md border border-zinc-800">
            <table className="w-full text-left text-sm">
              <tbody className="divide-y divide-zinc-800/70">
                {[
                  [SIGNATURE_HEADERS.SIGNATURE, "sha256=<hex digest>"],
                  [SIGNATURE_HEADERS.TIMESTAMP, "Unix seconds when signed; reject if too old"],
                  [SIGNATURE_HEADERS.EVENT, "ID of the captured event (stable across replays)"],
                  [SIGNATURE_HEADERS.DELIVERY, "ID of this delivery (use for de-duplication)"],
                ].map(([name, desc]) => (
                  <tr key={name}>
                    <td className="w-72 px-3 py-2"><Mono className="text-sky-300">{name}</Mono></td>
                    <td className="px-3 py-2 text-zinc-400">{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="relative">
            <div className="absolute right-2 top-2">
              <CopyField value={SNIPPET} display={<span className="text-xs text-zinc-500">verify.ts</span>} />
            </div>
            <pre className="overflow-x-auto rounded-md border border-zinc-800 bg-zinc-950 p-4 pr-28 font-mono text-xs leading-relaxed text-zinc-300" data-testid="hmac-snippet">
              {SNIPPET}
            </pre>
          </div>
        </Card>
      </div>
      <CreateWorkspaceDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
