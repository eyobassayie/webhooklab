import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

/**
 * API_URL comes from the monorepo's root .env (shared with the API). Read only that
 * key: Vite's loadEnv would also pick up NODE_ENV=development from that file and turn
 * production builds into dev builds.
 */
function apiUrl(): string {
  if (process.env.API_URL) return process.env.API_URL;
  const file = `${repoRoot}.env`;
  const parsed = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  return parsed.API_URL ?? "http://localhost:4000";
}

export default defineConfig(() => {
  const target = apiUrl();

  // The dashboard talks to the API through this proxy, so the browser sees one
  // origin: HttpOnly auth cookies just work and no CORS preflight is needed.
  // In production, put the same three paths behind your reverse proxy.
  const proxy = {
    "/api": { target, changeOrigin: false },
    "/in": { target, changeOrigin: false },
    "/socket.io": { target, ws: true, changeOrigin: false },
  };

  return {
    plugins: [react(), tailwindcss()],
    server: { port: 5173, strictPort: true, proxy },
    preview: { port: 5173, strictPort: true, proxy },
  };
});
