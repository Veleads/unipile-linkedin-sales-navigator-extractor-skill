/**
 * Offline test helpers. `stubFetch` replaces global fetch for anything that is
 * not this machine, so no test can reach Unipile; local hook requests still go
 * through the real fetch.
 */

const realFetch = globalThis.fetch;

export const SN_PEOPLE_URL = "https://www.linkedin.com/sales/search/people?query=(keywords%3Atest)";
export const SN_COMPANY_URL = "https://www.linkedin.com/sales/search/company?query=(keywords%3Atest)";

export function testConfig(overrides = {}) {
  return {
    apiKey: "test-key",
    baseUrl: "https://api.unipile.com",
    maxRetries: 2,
    maxRetryAfterMs: 120_000,
    delayMinMs: 0,
    delayMaxMs: 0,
    pageLimit: 50,
    jobPageLimit: 50,
    jobRegion: "92000000",
    ...overrides,
  };
}

export function json(body, { status = 200, headers = {} } = {}) {
  return { status, json: body, headers };
}

export function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      return realFetch(input, init);
    }
    const call = {
      method: init.method ?? "GET",
      url,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: init.body ? JSON.parse(init.body) : undefined,
      headers: init.headers ?? {},
    };
    calls.push(call);
    const out = (await handler(call, calls)) ?? {
      status: 599,
      json: { title: `unexpected ${call.method} ${call.path}` },
    };
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json", ...(out.headers ?? {}) },
    });
  };
  return calls;
}

export function restoreFetch() {
  globalThis.fetch = realFetch;
}

/**
 * Deterministic and fast: Math.random 0.2 skips humanDelay's occasional long
 * "reading" pause, and console noise from the CLI's progress lines is muted.
 */
export function quiet() {
  const saved = { random: Math.random, error: console.error, warn: console.warn };
  Math.random = () => 0.2;
  console.error = () => {};
  console.warn = () => {};
  return () => {
    Math.random = saved.random;
    console.error = saved.error;
    console.warn = saved.warn;
  };
}
