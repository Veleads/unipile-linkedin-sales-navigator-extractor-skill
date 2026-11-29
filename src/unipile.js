export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Unipile v2 rejects a Sales Navigator search `limit` above this (400 api/invalid_parameters). */
export const SALES_NAV_MAX_LIMIT = 50;

/** Accounts are listed with offset paging; 50 per call keeps well inside any cap. */
const ACCOUNTS_PAGE_LIMIT = 50;

export class UnipileError extends Error {
  constructor(message, { status, body, type, retryAfterMs, quotaExhausted } = {}) {
    super(message);
    this.name = "UnipileError";
    this.status = status;
    this.body = body;
    // RFC 7807 problem `type`, e.g. "provider/insufficient_permissions".
    this.type = type ?? null;
    this.retryAfterMs = retryAfterMs ?? null;
    // A 429 whose Retry-After is too long to sit out on this account.
    this.quotaExhausted = Boolean(quotaExhausted);
  }
}

/** 429 and 5xx are worth retrying; 4xx client errors are not. */
const isRetryable = (status) => status === 429 || (status >= 500 && status < 600);

/** Retry-After is a number of seconds in v2; an HTTP date is accepted too. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value == null || String(value).trim() === "") return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : null;
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.max(0, at - now) || null;
  return null;
}

/**
 * Round-robin cursor per workload. "search" draws from Sales Navigator seats
 * only; "profile" and "jobs" draw from every account with classic LinkedIn.
 */
const ROTATION_CURSORS = {
  search: "searchIndex",
  profile: "profileIndex",
  jobs: "jobsIndex",
};

export function isLinkedInAccount(account) {
  const provider = String(account?.provider ?? account?.type ?? "").toLowerCase();
  return provider === "linkedin";
}

/** `metadata.products_connection_status[product]`, lower-cased, or null. */
export function productStatus(account, product) {
  const value = account?.metadata?.products_connection_status?.[product];
  return value == null ? null : String(value).toLowerCase();
}

function accountStatus(account) {
  return String(account?.status ?? "").toLowerCase();
}

/**
 * Usable at all: API access not locked and at least one product running.
 * `degraded` / `partial` still have a running product; which one is checked
 * per workload by hasSalesNavigator / hasClassic.
 */
export function isConnectedAccount(account) {
  if (account?.is_locked) return false;
  const status = accountStatus(account);
  return status === "running" || status === "degraded" || status === "partial";
}

/** v2: a Sales Navigator seat is a running `sales_navigator` product. */
export function hasSalesNavigator(account) {
  return productStatus(account, "sales_navigator") === "running";
}

/**
 * Classic LinkedIn (company profiles, job search). Unipile only reports
 * per-product status when the account has several products, so a plain
 * `running` account without the map counts as classic.
 */
export function hasClassic(account) {
  const classic = productStatus(account, "classic");
  if (classic) return classic === "running";
  return accountStatus(account) === "running";
}

/** e.g. "running; classic:running,sales_navigator:running" or "disconnected,locked". */
export function accountStatusSummary(account) {
  const status = accountStatus(account) || "unknown";
  const locked = account?.is_locked ? ",locked" : "";
  const products = account?.metadata?.products_connection_status;
  const parts =
    products && typeof products === "object"
      ? Object.entries(products).map(([product, value]) => `${product}:${value}`)
      : [];
  return parts.length ? `${status}${locked}; ${parts.join(",")}` : `${status}${locked}`;
}

/** The account itself is unusable for this run (auth, seat, lock, disconnect). */
export function accountSpecificError(err) {
  if (!(err instanceof UnipileError)) return false;
  const status = err.status;
  const type = String(err.type ?? "");
  // 401 api/* is our API key, not the LinkedIn account: rotating cannot help.
  if (status === 401 && type.startsWith("api/")) return false;
  if (status === 401 || status === 403) return true;
  if (status === 404 || status === 429 || (status >= 500 && status < 600)) return false;
  if (status && status >= 400 && status < 500) {
    const body =
      typeof err.body === "string" ? err.body : JSON.stringify(err.body ?? "");
    const text = `${err.message} ${type} ${body}`.toLowerCase();
    return /disconnected|not connected|reconnect|locked|insufficient.?permissions|sales.?navigator|invalid.?account|account.*(invalid|disabled|expired|stopped|not found)|source.*(stopped|error|credentials)/.test(
      text,
    );
  }
  return false;
}

export class UnipileClient {
  constructor(config) {
    this.config = config;
    this.linkedinAccounts = [];
    this.searchIndex = 0;
    this.profileIndex = 0;
    this.jobsIndex = 0;
    this.accountsLoaded = false;
    this.didLogPools = false;
  }

  async request(path, { method = "GET", query = {}, body } = {}) {
    const url = new URL(path, this.config.baseUrl);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, value);
      }
    }

    const headers = {
      "X-API-KEY": this.config.apiKey,
      accept: "application/json",
    };
    if (body !== undefined) headers["content-type"] = "application/json";

    const maxRetries = this.config.maxRetries ?? 4;
    const maxRetryAfterMs = this.config.maxRetryAfterMs ?? 120_000;

    let lastError;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      let response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (cause) {
        // Network-level failure: retry with backoff.
        lastError = new UnipileError(`Network error calling ${path}: ${cause.message}`);
        if (attempt === maxRetries) throw lastError;
        await sleep(this.backoffMs(attempt));
        continue;
      }

      const text = await response.text();
      let parsed;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = text;
      }

      if (response.ok) return parsed;

      // v2 errors are RFC 7807: { object: "Error", status, type, title, detail, req_id }.
      const problem = parsed && typeof parsed === "object" ? parsed : null;
      const type = typeof problem?.type === "string" ? problem.type : null;
      const detail =
        (problem && (problem.detail || problem.title || problem.message)) ||
        (typeof parsed === "string" ? parsed.slice(0, 300) : "") ||
        response.statusText;
      const tags = [type, problem?.req_id ? `req_id ${problem.req_id}` : null].filter(Boolean);
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      const quotaExhausted =
        response.status === 429 && retryAfterMs != null && retryAfterMs > maxRetryAfterMs;

      lastError = new UnipileError(
        `Unipile ${response.status} on ${path}: ${detail}${tags.length ? ` (${tags.join(", ")})` : ""}`,
        { status: response.status, body: parsed, type, retryAfterMs, quotaExhausted },
      );

      if (!isRetryable(response.status) || attempt === maxRetries || quotaExhausted) {
        throw lastError;
      }

      // Honour Retry-After (Unipile's 429 api/too_many_requests sends one).
      // Stay on the same account.
      const waitMs = retryAfterMs ?? this.backoffMs(attempt);
      console.warn(
        `  ! ${response.status}${type ? ` ${type}` : ""} from Unipile, retrying in ` +
          `${Math.round(waitMs / 1000)}s (attempt ${attempt + 1}/${maxRetries})`,
      );
      await sleep(waitMs);
    }

    throw lastError;
  }

  backoffMs(attempt) {
    // 2s, 4s, 8s, 16s ... plus jitter to avoid lockstep retries.
    return 2000 * 2 ** attempt + Math.floor(Math.random() * 500);
  }

  /** `/v2/{account_id}<rest>` for account-scoped routes. */
  accountPath(accountId, rest) {
    return `/v2/${encodeURIComponent(accountId)}${rest}`;
  }

  listAccounts({ offset = 0, limit = ACCOUNTS_PAGE_LIMIT } = {}) {
    return this.request("/v2/accounts", { query: { offset, limit } });
  }

  getAccount(accountId) {
    return this.request(`/v2/accounts/${encodeURIComponent(accountId)}`);
  }

  async fetchAllAccounts() {
    const items = [];
    let offset = 0;
    // Guard against a server that keeps saying has_more.
    for (let page = 0; page < 200; page++) {
      const data = await this.listAccounts({ offset, limit: ACCOUNTS_PAGE_LIMIT });
      const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
      items.push(...rows);
      offset += rows.length;
      if (!rows.length || data?.has_more !== true) break;
    }
    return items;
  }

  async ensureLinkedInAccounts() {
    if (this.accountsLoaded) return this.linkedinAccounts;

    const items = await this.fetchAllAccounts();
    this.linkedinAccounts = items
      .filter(isLinkedInAccount)
      .filter(isConnectedAccount)
      .map((account) => ({
        id: account.id,
        name: account.name ?? "",
        hasSalesNavigator: hasSalesNavigator(account),
        hasClassic: hasClassic(account),
        skipped: false,
        skippedKinds: new Set(),
      }))
      .filter((account) => account.id);

    if (!this.linkedinAccounts.length) {
      throw new Error(
        "No connected LinkedIn accounts found in Unipile. Connect a LinkedIn account and retry.",
      );
    }

    this.accountsLoaded = true;
    this.logAccountPools();
    return this.linkedinAccounts;
  }

  logAccountPools() {
    if (this.didLogPools) return;
    this.didLogPools = true;
    const connected = this.activeAccounts();
    const sn = this.pool("search");
    const classic = this.pool("profile");
    console.error(
      `LinkedIn accounts: ${connected.length} connected, ${sn.length} with Sales Navigator.\n` +
        `  Sales Navigator search round-robins the ${sn.length} seat(s) that have it.\n` +
        `  Company profiles and job search round-robin the ${classic.length} with classic LinkedIn running.`,
    );
    if (!sn.length) {
      console.error(`  ! No Sales Navigator seat connected, so extract will fail.`);
    }
  }

  activeAccounts(kind) {
    return this.linkedinAccounts.filter(
      (account) =>
        account.id && !account.skipped && !(kind && account.skippedKinds?.has(kind)),
    );
  }

  pool(kind) {
    const connected = this.activeAccounts(kind);
    // Sales Navigator search only works on a seat that actually holds the
    // subscription. No fallback to plain accounts: borrowing one there just
    // trades a clear error for an empty or misleading result set.
    if (kind === "search") return connected.filter((account) => account.hasSalesNavigator);
    return connected.filter((account) => account.hasClassic);
  }

  poolEmptyMessage(kind) {
    if (kind === "search") {
      return (
        "No connected LinkedIn account has a running Sales Navigator product, which " +
        "Sales Navigator search requires. Run `npm run accounts` to see what is " +
        "connected, or `npm run connect` to add a seat that has it."
      );
    }
    return "No connected LinkedIn accounts with classic LinkedIn running are available.";
  }

  pickAccount(kind, excludeIds = new Set()) {
    const available = this.pool(kind).filter((account) => !excludeIds.has(account.id));
    if (!available.length) return null;
    // Each workload keeps its own cursor so one does not skew another's spread.
    const indexKey = ROTATION_CURSORS[kind] ?? "profileIndex";
    const account = available[this[indexKey] % available.length];
    this[indexKey] += 1;
    return account.id;
  }

  /**
   * With `kind`, drop the account from that workload only (Unipile's route
   * quotas are per account per route). Without it, drop it for the whole run.
   */
  skipAccount(accountId, reason, kind) {
    const account = this.linkedinAccounts.find((item) => item.id === accountId);
    if (!account || account.skipped) return;
    if (kind) {
      if (account.skippedKinds.has(kind)) return;
      account.skippedKinds.add(kind);
      console.warn(
        `  ! skipping account ${accountId} for ${kind} for the rest of this run` +
          `${reason ? `: ${reason}` : ""}`,
      );
      return;
    }
    account.skipped = true;
    console.warn(`  ! skipping account ${accountId}${reason ? `: ${reason}` : ""}`);
  }

  async withAccountRotation(kind, fn) {
    await this.ensureLinkedInAccounts();

    // Fail up front with a reason rather than after an opaque exhausted loop.
    if (!this.pool(kind).length) throw new Error(this.poolEmptyMessage(kind));

    const tried = new Set();
    let lastError;

    while (true) {
      const accountId = this.pickAccount(kind, tried);
      if (!accountId) break;
      tried.add(accountId);

      try {
        return await fn(accountId);
      } catch (err) {
        lastError = err;
        if (accountSpecificError(err)) {
          this.skipAccount(accountId, err.message);
          continue;
        }
        if (err instanceof UnipileError && err.quotaExhausted) {
          // Offset paging is account-independent, so the next seat can serve
          // the same page.
          this.skipAccount(accountId, err.message, kind);
          continue;
        }
        throw err;
      }
    }

    throw lastError || new Error(this.poolEmptyMessage(kind));
  }

  /**
   * One page of a Sales Navigator search from a URL (people or companies).
   * Offset paging: any seat can serve any page.
   */
  search({ url, offset = 0, limit = SALES_NAV_MAX_LIMIT }) {
    const pageSize = Math.max(1, Math.min(Number(limit) || SALES_NAV_MAX_LIMIT, SALES_NAV_MAX_LIMIT));
    return this.withAccountRotation("search", (accountId) =>
      this.request(this.accountPath(accountId, "/linkedin/sales-navigator/search"), {
        method: "POST",
        query: { offset, limit: pageSize },
        body: { url },
      }),
    );
  }

  getCompanyProfile(identifier) {
    const encoded = encodeURIComponent(identifier);
    return this.withAccountRotation("profile", (accountId) =>
      this.request(this.accountPath(accountId, `/linkedin/company/${encoded}`)),
    );
  }

  /**
   * One page of classic LinkedIn job search for a numeric company id.
   * Round-robins every classic account; classic search needs no subscription.
   *
   * `region` matters: without it LinkedIn scopes the search to the acting
   * account's own location, so a company that only posts abroad returns 0.
   * v1's `region` is v2's `primary_location` (a LOCATION parameter id).
   */
  searchJobs({ companyId, offset = 0, limit, region }) {
    return this.withAccountRotation("jobs", (accountId) =>
      this.request(this.accountPath(accountId, "/linkedin/search/jobs"), {
        method: "POST",
        query: { offset, limit },
        body: {
          company: [String(companyId)],
          sort_by: "DATE",
          ...(region ? { primary_location: String(region) } : {}),
        },
      }),
    );
  }

  /**
   * Hosted-auth wizard URL. Application-scoped (API key only, no LinkedIn
   * account). v2 has no notify_url: on success Unipile redirects the browser
   * to `redirectUri` with `account_id`, `provider` and `state`; on failure
   * with `error_title`.
   */
  createHostedAuthLink({ providers = ["linkedin"], expiresOn, redirectUri, state } = {}) {
    if (!redirectUri) throw new Error("Unipile v2 hosted auth needs a redirect_uri.");
    return this.request("/v2/auth/link", {
      method: "POST",
      body: {
        providers,
        expires_on: expiresOn,
        redirect_uri: redirectUri,
        ...(state ? { state } : {}),
      },
    });
  }
}
