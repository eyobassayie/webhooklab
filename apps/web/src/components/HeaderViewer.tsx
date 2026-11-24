import { CopyButton } from "./ui";

type Value = string | number | boolean | null | undefined | unknown[];

/** Key/value table for HTTP headers or query params. */
export function HeaderViewer({ entries, empty = "None" }: { entries: Record<string, unknown> | null | undefined; empty?: string }) {
  const rows = Object.entries(entries ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (rows.length === 0) return <p className="px-1 py-3 text-sm text-zinc-500">{empty}</p>;

  const asText = (v: unknown) => (Array.isArray(v) ? (v as Value[]).join(", ") : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
  const all = rows.map(([k, v]) => `${k}: ${asText(v)}`).join("\n");

  return (
    <div className="relative overflow-hidden rounded-md border border-zinc-800">
      <CopyButton value={all} label="Copy all" className="absolute right-2 top-1.5 bg-zinc-950/80" />
      <table className="w-full table-fixed text-left font-mono text-xs">
        <tbody>
          {rows.map(([key, value]) => (
            <tr key={key} className="border-b border-zinc-800/70 last:border-0 odd:bg-zinc-900/30">
              <td className="w-1/3 truncate py-1.5 pl-3 pr-2 align-top text-sky-300" title={key}>
                {key}
              </td>
              <td className="break-all py-1.5 pr-3 align-top text-zinc-300">{asText(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
