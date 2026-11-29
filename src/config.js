import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Minimal .env reader so the project stays dependency-free.
 * Real process env always wins over the file.
 */
function loadDotEnv() {
  const path = join(ROOT, ".env");
  if (!existsSync(path)) return;

  for (const rawLine of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eq = line.indexOf("=");
    if (eq === -1) continue;

    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

export const DEFAULT_BASE_URL = "https://api.unipile.com";

/**
 * Unipile v2 has one global origin (no per-workspace DSN). Accept it with or
 * without a scheme, a trailing slash or a trailing /v2, since every request
 * path already starts with /v2.
 */
export function normalizeBaseUrl(raw) {
  const value = String(raw || "").trim() || DEFAULT_BASE_URL;
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  return withScheme.replace(/\/+$/, "").replace(/\/v2$/i, "");
}

export function getConfig() {
  const apiKey = process.env.UNIPILE_V2_API_KEY?.trim();

  if (!apiKey) {
    const legacy = process.env.UNIPILE_API_KEY?.trim()
      ? "\nUNIPILE_API_KEY / UNIPILE_DSN are Unipile v1 settings and are no longer used."
      : "";
    throw new Error(
      `Missing required env var: UNIPILE_V2_API_KEY (a Service Key of your Unipile v2 application).\n` +
        `Copy .env.example to .env and fill it in.${legacy}`,
    );
  }

  return {
    apiKey,
    baseUrl: normalizeBaseUrl(process.env.UNIPILE_V2_BASE_URL),
    // Pause between pages. LinkedIn throttles aggressive pagination.
    delayMinMs: Number(process.env.DELAY_MIN_MS ?? 2500),
    delayMaxMs: Number(process.env.DELAY_MAX_MS ?? 6500),
    maxRetries: Number(process.env.MAX_RETRIES ?? 4),
    // Longest Retry-After the client sleeps through on the same account. A
    // longer one (e.g. Unipile's per-account daily route quota) moves the work
    // to the next account instead of stalling the run for hours.
    maxRetryAfterMs: Number(process.env.MAX_RETRY_AFTER_SECONDS ?? 120) * 1000,
    // Unipile v2 rejects limit > 50 on Sales Navigator search.
    pageLimit: 50,
    jobPageLimit: 50,
    // Classic job search defaults to the acting account's location.
    // "Worldwide" keeps a company's postings visible regardless of seat country.
    jobRegion: process.env.JOB_REGION?.trim() || "92000000",
    outputDir: process.env.OUTPUT_DIR?.trim() || join(ROOT, "output"),
    connectHookPort: Number(process.env.CONNECT_HOOK_PORT ?? 8787),
    connectHookToken: process.env.CONNECT_HOOK_TOKEN?.trim() || "",
    // Only used with --no-tunnel, when you run your own tunnel.
    connectHookPublicUrl: process.env.CONNECT_HOOK_PUBLIC_URL?.trim() || "",
    // Unipile v2 requires a redirect_uri on every hosted-auth link. `connect
    // --direct` has no hook to land on, so the browser goes here instead.
    connectDirectRedirectUrl:
      process.env.CONNECT_DIRECT_REDIRECT_URL?.trim() || "https://www.linkedin.com/",
    // How often the running hook checks GET /v2/accounts for a new account
    // while a wizard it handed out is still valid.
    connectPollMs: Number(process.env.CONNECT_POLL_SECONDS ?? 30) * 1000,
    connectLogPath: join(
      process.env.OUTPUT_DIR?.trim() || join(ROOT, "output"),
      "connections.jsonl",
    ),
  };
}
