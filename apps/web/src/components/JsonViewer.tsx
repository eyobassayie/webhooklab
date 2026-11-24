import { Fragment, useMemo } from "react";
import { CopyButton } from "./ui";

const TOKEN = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\btrue\b|\bfalse\b|\bnull\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function classFor(token: string): string {
  if (token.startsWith('"')) return token.trimEnd().endsWith(":") ? "text-sky-300" : "text-emerald-300";
  if (token === "true" || token === "false") return "text-violet-300";
  if (token === "null") return "text-zinc-500";
  return "text-amber-300";
}

/** Pretty-prints a value as syntax-highlighted JSON (rendered as text, never HTML). */
export function JsonViewer({ value, maxHeight = "28rem" }: { value: unknown; maxHeight?: string }) {
  const text = useMemo(() => JSON.stringify(value, null, 2) ?? "undefined", [value]);
  const parts = useMemo(() => {
    const out: { text: string; cls?: string }[] = [];
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      const index = match.index ?? 0;
      if (index > last) out.push({ text: text.slice(last, index) });
      const token = match[0];
      if (match[2]) {
        // Key: colour the quoted name, leave the colon plain.
        const name = token.slice(0, token.length - match[2].length);
        out.push({ text: name, cls: "text-sky-300" }, { text: match[2] });
      } else {
        out.push({ text: token, cls: classFor(token) });
      }
      last = index + token.length;
    }
    if (last < text.length) out.push({ text: text.slice(last) });
    return out;
  }, [text]);

  return (
    <div className="relative rounded-md border border-zinc-800 bg-zinc-950">
      <CopyButton value={text} label="Copy" className="absolute right-2 top-2 bg-zinc-950/80" />
      <pre className="overflow-auto p-3 pr-20 font-mono text-xs leading-relaxed text-zinc-300" style={{ maxHeight }}>
        {parts.map((p, i) =>
          p.cls ? (
            <span key={i} className={p.cls}>
              {p.text}
            </span>
          ) : (
            <Fragment key={i}>{p.text}</Fragment>
          ),
        )}
      </pre>
    </div>
  );
}

/** Raw text block with copy. */
export function RawViewer({ text, maxHeight = "28rem" }: { text: string; maxHeight?: string }) {
  return (
    <div className="relative rounded-md border border-zinc-800 bg-zinc-950">
      <CopyButton value={text} label="Copy" className="absolute right-2 top-2 bg-zinc-950/80" />
      <pre className="overflow-auto whitespace-pre-wrap break-all p-3 pr-20 font-mono text-xs leading-relaxed text-zinc-300" style={{ maxHeight }}>
        {text || <span className="text-zinc-600">(empty)</span>}
      </pre>
    </div>
  );
}
