/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Optional absolute API origin. Empty (default) = same origin via the dev/preview proxy. */
  readonly VITE_API_BASE_URL?: string;
}
