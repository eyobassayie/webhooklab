// Production bundler for the Node apps: `node scripts/bundle.mjs <outdir> <entry...>`.
//
// The workspace packages export TypeScript source, so the apps are bundled into
// plain ESM JavaScript (no tsx at runtime). Everything is inlined except Prisma,
// whose generated client and query engine must live in node_modules, and optional
// native add-ons that their packages load inside try/catch.
import { build } from "esbuild";

const [outdir, ...entryPoints] = process.argv.slice(2);
if (!outdir || entryPoints.length === 0) {
  console.error("usage: node scripts/bundle.mjs <outdir> <entry...>");
  process.exit(1);
}

await build({
  entryPoints,
  outdir,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: true,
  legalComments: "none",
  logLevel: "warning",
  external: ["@prisma/client", ".prisma/client", "bufferutil", "utf-8-validate", "msgpackr-extract", "pino-pretty"],
  // Bundled CommonJS dependencies still call require() and use __dirname.
  banner: {
    js: [
      'import { createRequire as __wlCreateRequire } from "node:module";',
      'import { fileURLToPath as __wlFileURLToPath } from "node:url";',
      'import { dirname as __wlDirname } from "node:path";',
      "const require = __wlCreateRequire(import.meta.url);",
      "const __filename = __wlFileURLToPath(import.meta.url);",
      "const __dirname = __wlDirname(__filename);",
    ].join("\n"),
  },
});
