import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { UnipileClient, UnipileError, parseRetryAfter } from "../src/unipile.js";
import { extract } from "../src/extract.js";
import { fetchJobsForCompany } from "../src/jobs.js";
import { mintConnectUrl, parseProviders, providersForRequest } from "../src/connect.js";
import { accountsPage, companyItem, jobItem, peopleItem } from "./fixtures.js";
import {
  SN_COMPANY_URL,
  SN_PEOPLE_URL,
  json,
  quiet,
  restoreFetch,
  stubFetch,
  testConfig,
} from "./helpers.js";

let unquiet;
before(() => {
  unquiet = quiet();
});
after(() => unquiet());
afterEach(() => restoreFetch());

const isAccounts = (call) => call.method === "GET" && call.path === "/v2/accounts";
const isSearch = (call) =>
  call.method === "POST" && /^\/v2\/[^/]+\/linkedin\/sales-navigator\/search$/.test(call.path);
const accountOf = (call) => call.path.split("/")[2];

function people(from, count) {
  return Array.from({ length: count }, (_, i) => ({
    ...peopleItem,
    id: `ACwAAA_${from + i}`,
    public_identifier: `p-${from + i}`,
  }));
}

function companies(from, count) {
  return Array.from({ length: count }, (_, i) => ({ ...companyItem, id: String(from + i) }));
}

test("accounts: v2 list, Sales Navigator seats and classic pools", async () => {
  const calls = stubFetch((call) => (isAccounts(call) ? json(accountsPage) : null));
  const client = new UnipileClient(testConfig());
  await client.ensureLinkedInAccounts();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin, "https://api.unipile.com");
  assert.deepEqual(calls[0].query, { offset: "0", limit: "50" });
  assert.equal(calls[0].headers["X-API-KEY"], "test-key");

  // Locked, disconnected and non-LinkedIn accounts are left out; SN seat =
  // metadata.products_connection_status.sales_navigator === "running".
  assert.deepEqual(client.pool("search").map((a) => a.id), ["acc_sn1", "acc_sn2"]);
  // acc_sn2's classic product is errored; acc_classic has no product map.
  assert.deepEqual(client.pool("profile").map((a) => a.id), ["acc_sn1", "acc_classic"]);
});

test("accounts: offset paging follows has_more", async () => {
  const [a, b, c] = accountsPage.data;
  const calls = stubFetch((call) => {
    if (!isAccounts(call)) return null;
    return call.query.offset === "0"
      ? json({ object: "Accounts", data: [a, b], has_more: true })
      : json({ object: "Accounts", data: [c], has_more: false });
  });
  const items = await new UnipileClient(testConfig()).fetchAllAccounts();
  assert.deepEqual(items.map((x) => x.id), ["acc_sn1", "acc_sn2", "acc_classic"]);
  assert.deepEqual(calls.map((x) => x.query.offset), ["0", "2"]);
});

test("search: v2 Sales Navigator URL request, limit clamped to 50, round-robin", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) return json({ data: [], total_count: 0 });
    return null;
  });
  const client = new UnipileClient(testConfig());
  await client.search({ url: SN_PEOPLE_URL, offset: 100, limit: 100 });
  await client.search({ url: SN_PEOPLE_URL, offset: 150, limit: 50 });

  const searches = calls.filter(isSearch);
  assert.equal(searches[0].path, "/v2/acc_sn1/linkedin/sales-navigator/search");
  assert.deepEqual(searches[0].query, { offset: "100", limit: "50" });
  assert.deepEqual(searches[0].body, { url: SN_PEOPLE_URL });
  assert.equal(searches[0].headers["content-type"], "application/json");
  assert.equal(searches[1].path, "/v2/acc_sn2/linkedin/sales-navigator/search");
});

test("extract: offset paging by returned page size until total_count", async () => {
  const pages = { 0: people(0, 50), 50: people(50, 50), 100: people(100, 20) };
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) {
      return json({ data: pages[call.query.offset] ?? [], total_count: 120 });
    }
    return null;
  });
  const config = testConfig();
  const client = new UnipileClient(config);
  const result = await extract({ client, config, url: SN_PEOPLE_URL });

  assert.deepEqual(calls.filter(isSearch).map((c) => c.query.offset), ["0", "50", "100"]);
  assert.equal(result.kind, "people");
  assert.equal(result.items.length, 120);
  assert.equal(result.totalCount, 120);
  assert.equal(result.pages, 3);
  assert.equal(result.requested, null);
  assert.equal(result.items[0].network_distance, "DISTANCE_2");
});

test("extract: --count stops early and short pages advance offset by what came back", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) {
      const offset = Number(call.query.offset);
      return json({ data: people(offset, 30), total_count: 23315 });
    }
    return null;
  });
  const config = testConfig();
  const result = await extract({
    client: new UnipileClient(config),
    config,
    url: SN_PEOPLE_URL,
    count: 70,
  });
  assert.deepEqual(calls.filter(isSearch).map((c) => c.query.offset), ["0", "30", "60"]);
  assert.equal(result.items.length, 70);
  assert.equal(result.requested, 70);
  assert.equal(result.totalCount, 23315);
});

test("extract: companies stop at LinkedIn's 1000-result cap", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) {
      const offset = Number(call.query.offset);
      return json({ data: companies(offset, 50), total_count: 3656 });
    }
    return null;
  });
  const config = testConfig();
  const result = await extract({ client: new UnipileClient(config), config, url: SN_COMPANY_URL });
  assert.equal(result.kind, "companies");
  assert.equal(calls.filter(isSearch).length, 20);
  assert.equal(result.items.length, 1000);
  assert.equal(result.items[0].profile_url, "https://www.linkedin.com/sales/company/0");
  assert.equal(result.items[0].headcount, "22");
});

test("retry: 429 with a short Retry-After waits and retries on the same account", async () => {
  let first = true;
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) {
      if (first) {
        first = false;
        return json(
          { object: "Error", status: 429, type: "api/too_many_requests", title: "Too many requests" },
          { status: 429, headers: { "retry-after": "1" } },
        );
      }
      return json({ data: people(0, 1), total_count: 1 });
    }
    return null;
  });
  const client = new UnipileClient(testConfig());
  const started = Date.now();
  const page = await client.search({ url: SN_PEOPLE_URL, offset: 0, limit: 50 });
  const waited = Date.now() - started;

  const searches = calls.filter(isSearch);
  assert.equal(page.data.length, 1);
  assert.deepEqual(searches.map(accountOf), ["acc_sn1", "acc_sn1"]);
  assert.ok(waited >= 900, `expected to honour Retry-After: 1, waited ${waited}ms`);
});

test("retry: a Retry-After too long to sit out moves that workload to the next seat", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call) && accountOf(call) === "acc_sn1") {
      return json(
        { object: "Error", status: 429, type: "api/too_many_requests", title: "Too many requests" },
        { status: 429, headers: { "retry-after": "3600" } },
      );
    }
    if (isSearch(call)) return json({ data: [], total_count: 0 });
    if (call.path.endsWith("/linkedin/company/acme")) return json({ id: "2222", name: "Acme" });
    return null;
  });
  const client = new UnipileClient(testConfig());
  await client.search({ url: SN_PEOPLE_URL, offset: 0 });
  await client.search({ url: SN_PEOPLE_URL, offset: 50 });
  await client.getCompanyProfile("acme");

  assert.deepEqual(calls.filter(isSearch).map(accountOf), ["acc_sn1", "acc_sn2", "acc_sn2"]);
  // The route quota is per route: acc_sn1 still serves company profiles.
  const profile = calls.find((c) => c.path.endsWith("/linkedin/company/acme"));
  assert.equal(accountOf(profile), "acc_sn1");
});

test("errors: 403 provider/insufficient_permissions skips the seat; 401 api/* is fatal", async () => {
  let calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call) && accountOf(call) === "acc_sn1") {
      return json(
        {
          object: "Error",
          status: 403,
          type: "provider/insufficient_permissions",
          title: "Insufficient permissions",
          detail: "No Sales Navigator subscription.",
          req_id: "req_1",
        },
        { status: 403 },
      );
    }
    if (isSearch(call)) return json({ data: [], total_count: 0 });
    return null;
  });
  const client = new UnipileClient(testConfig());
  await client.search({ url: SN_PEOPLE_URL, offset: 0 });
  assert.deepEqual(calls.filter(isSearch).map(accountOf), ["acc_sn1", "acc_sn2"]);
  assert.deepEqual(client.pool("search").map((a) => a.id), ["acc_sn2"]);

  restoreFetch();
  calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (isSearch(call)) {
      return json(
        { object: "Error", status: 401, type: "api/unauthorized", title: "Invalid API key" },
        { status: 401 },
      );
    }
    return null;
  });
  const fresh = new UnipileClient(testConfig());
  await assert.rejects(fresh.search({ url: SN_PEOPLE_URL, offset: 0 }), (err) => {
    assert.ok(err instanceof UnipileError);
    assert.equal(err.status, 401);
    assert.equal(err.type, "api/unauthorized");
    assert.match(err.message, /Unipile 401 on \/v2\/acc_sn1\/.*\(api\/unauthorized\)/);
    return true;
  });
  assert.equal(calls.filter(isSearch).length, 1);
});

test("company profile: GET /v2/{account}/linkedin/company/{id}", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (call.method === "GET" && call.path === "/v2/acc_sn1/linkedin/company/7944994") {
      return json({ object: "CompanyProfile", id: "7944994", name: "Unipile" });
    }
    return null;
  });
  const profile = await new UnipileClient(testConfig()).getCompanyProfile("7944994");
  assert.equal(profile.name, "Unipile");
  assert.equal(calls.at(-1).body, undefined);
});

test("jobs: v2 classic job search body and offset paging", async () => {
  const calls = stubFetch((call) => {
    if (isAccounts(call)) return json(accountsPage);
    if (call.method === "POST" && call.path.endsWith("/linkedin/search/jobs")) {
      const offset = Number(call.query.offset);
      const count = offset === 0 ? 50 : 10;
      const data = Array.from({ length: count }, (_, i) => ({
        ...jobItem,
        id: String(offset + i),
      }));
      return json({ data, total_count: 60 });
    }
    return null;
  });
  const config = testConfig();
  const result = await fetchJobsForCompany({
    client: new UnipileClient(config),
    config,
    companyId: "2222",
  });
  const jobs = calls.filter((c) => c.path.endsWith("/linkedin/search/jobs"));
  assert.deepEqual(jobs.map((c) => c.path), [
    "/v2/acc_sn1/linkedin/search/jobs",
    "/v2/acc_classic/linkedin/search/jobs",
  ]);
  assert.deepEqual(jobs.map((c) => c.query), [
    { offset: "0", limit: "50" },
    { offset: "50", limit: "50" },
  ]);
  assert.deepEqual(jobs[0].body, {
    company: ["2222"],
    sort_by: "DATE",
    primary_location: "92000000",
  });
  assert.equal(result.jobs.length, 60);
  assert.equal(result.totalCount, 60);
  assert.equal(result.jobs[0]._raw, undefined);
});

test("hosted auth: POST /v2/auth/link with redirect_uri and state, no v1 fields", async () => {
  const calls = stubFetch((call) =>
    call.method === "POST" && call.path === "/v2/auth/link"
      ? json({ object: "HostedAuthLink", link: "https://auth.unipile.com/test" })
      : null,
  );
  const client = new UnipileClient(testConfig());
  const url = await mintConnectUrl(client, {
    providers: parseProviders("LINKEDIN"),
    hours: 2,
    redirectUri: "https://hook.example/done",
    state: "abc",
  });
  assert.equal(url, "https://auth.unipile.com/test");
  const { body } = calls[0];
  assert.deepEqual(Object.keys(body).sort(), ["expires_on", "providers", "redirect_uri", "state"]);
  assert.deepEqual(body.providers, ["linkedin"]);
  assert.equal(body.redirect_uri, "https://hook.example/done");
  assert.match(body.expires_on, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const hoursAhead = (Date.parse(body.expires_on) - Date.now()) / 3_600_000;
  assert.ok(hoursAhead > 1.9 && hoursAhead <= 2, `expires_on ${hoursAhead}h ahead`);
});

test("providers and Retry-After parsing", () => {
  assert.deepEqual(parseProviders(undefined), ["linkedin"]);
  assert.deepEqual(parseProviders("LINKEDIN, WhatsApp"), ["linkedin", "whatsapp"]);
  assert.equal(providersForRequest(parseProviders("*:social")), "*:SOCIAL");
  assert.deepEqual(providersForRequest([]), ["linkedin"]);
  assert.equal(parseRetryAfter("30"), 30_000);
  assert.equal(parseRetryAfter("0"), null);
  assert.equal(parseRetryAfter(null), null);
  const now = Date.parse("2026-11-28T10:00:00Z");
  assert.equal(parseRetryAfter("Sat, 28 Nov 2026 10:00:05 GMT", now), 5000);
});
