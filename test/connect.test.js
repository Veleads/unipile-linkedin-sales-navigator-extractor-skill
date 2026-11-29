import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnipileClient } from "../src/unipile.js";
import { appendConnectionLog, startConnectHook } from "../src/connect.js";
import { json, quiet, restoreFetch, stubFetch, testConfig } from "./helpers.js";

let unquiet;
before(() => {
  unquiet = quiet();
});
after(() => unquiet());
afterEach(() => restoreFetch());

const existing = { id: "acc_old", provider: "linkedin", name: "Old", status: "running", metadata: {} };

test("connect hook: wizard redirects back to /done; unknown state ignored; poll finds new accounts", async () => {
  let accounts = [existing];
  const calls = stubFetch((call) => {
    if (call.method === "GET" && call.path === "/v2/accounts") {
      return json({ object: "Accounts", data: accounts, has_more: false });
    }
    if (call.method === "POST" && call.path === "/v2/auth/link") {
      return json({ object: "HostedAuthLink", link: `https://auth.unipile.com/l/${calls.length}` });
    }
    return null;
  });

  const connected = [];
  const hook = await startConnectHook({
    client: new UnipileClient(testConfig()),
    port: 0,
    token: "tok",
    hours: 1,
    providers: ["linkedin"],
    label: "ali",
    pollMs: 0, // tests drive polling via pollNow()
    onConnected: (payload) => connected.push(payload),
    onEvent: () => {},
  });
  const base = `http://127.0.0.1:${hook.server.address().port}`;
  hook.setOrigin("https://hook.example");
  const mints = () => calls.filter((c) => c.path === "/v2/auth/link");

  try {
    // Token gate and the static landing page.
    assert.equal((await fetch(`${base}/connect`)).status, 403);
    const landing = await fetch(`${base}/connect?t=tok`);
    assert.equal(landing.status, 200);
    assert.match(await landing.text(), /href="\/go\?t=tok"/);

    // A link-preview bot never mints a wizard.
    const bot = await fetch(`${base}/go?t=tok`, {
      redirect: "manual",
      headers: { "user-agent": "WhatsApp/2.23" },
    });
    assert.equal(bot.status, 200);
    assert.equal(mints().length, 0);

    // A person gets a fresh wizard whose redirect_uri is this hook's /done.
    const go = await fetch(`${base}/go?t=tok`, { redirect: "manual" });
    assert.equal(go.status, 302);
    assert.match(go.headers.get("location"), /^https:\/\/auth\.unipile\.com\/l\//);
    const first = mints()[0].body;
    assert.equal(first.redirect_uri, "https://hook.example/done");
    assert.deepEqual(first.providers, ["linkedin"]);
    assert.match(first.state, /^[0-9a-f-]{36}$/);
    assert.equal("notify_url" in first, false);

    // A hand-typed /done with a state we never minted is not logged.
    const forged = await fetch(`${base}/done?account_id=acc_fake&provider=linkedin&state=nope`);
    assert.equal(forged.status, 200);
    assert.equal(connected.length, 0);

    // Unipile's success redirect.
    const done = await fetch(
      `${base}/done?account_id=acc_new&provider=linkedin&state=${first.state}`,
    );
    assert.match(await done.text(), /You are connected/);
    assert.equal(connected.length, 1);
    assert.equal(connected[0].status, "CREATION_SUCCESS");
    assert.equal(connected[0].account_id, "acc_new");
    assert.equal(connected[0].name, "ali");
    assert.equal(connected[0].source, "redirect");

    // The same state cannot be replayed.
    await fetch(`${base}/done?account_id=acc_other&state=${first.state}`);
    assert.equal(connected.length, 1);

    // Second visitor; they close the tab, so only the account poll sees them.
    await fetch(`${base}/go?t=tok`, { redirect: "manual" });
    const second = mints()[1].body;
    accounts = [
      existing,
      { id: "acc_new", provider: "linkedin", name: "New", status: "running", metadata: {} },
      { id: "acc_poll", provider: "linkedin", name: "Polled Person", status: "running", metadata: {} },
      { id: "acc_wa", provider: "whatsapp", name: "Phone", status: "running", metadata: {} },
    ];
    await hook.pollNow();
    assert.equal(connected.length, 2);
    assert.equal(connected[1].account_id, "acc_poll");
    assert.equal(connected[1].account_name, "Polled Person");
    assert.equal(connected[1].source, "poll");

    // Unipile's failure redirect shows the reason.
    const failed = await fetch(
      `${base}/done?error_title=${encodeURIComponent("Wrong <password>")}&state=${second.state}`,
    );
    assert.match(await failed.text(), /Wrong &lt;password&gt;/);
    assert.equal(connected.length, 2);

    // No wizard outstanding any more, so polling stops calling Unipile.
    const before = calls.length;
    await hook.pollNow();
    assert.equal(calls.length, before);
  } finally {
    await hook.close();
  }
});

test("connection log keeps the v1 row shape", () => {
  const dir = mkdtempSync(join(tmpdir(), "connect-log-"));
  try {
    const path = join(dir, "connections.jsonl");
    appendConnectionLog(path, {
      status: "CREATION_SUCCESS",
      account_id: "acc_new",
      name: "ali",
      source: "redirect",
    });
    const row = JSON.parse(readFileSync(path, "utf8").trim());
    assert.deepEqual(Object.keys(row), ["at", "status", "account_id", "name"]);
    assert.equal(row.account_id, "acc_new");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
