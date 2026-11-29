# Unipile lead extractor

Pull people or companies from a LinkedIn Sales Navigator search URL via the Unipile API v2, then optionally enrich companies with full LinkedIn profiles and classic job postings. Node CLI, no dependencies.

LinkedIn accounts are discovered from Unipile at runtime. Search, profile, and job calls round-robin across connected seats so you do not set an account id.

## Setup

```bash
copy .env.example .env
```

Fill in `UNIPILE_V2_API_KEY`: a Service Key of your Unipile v2 application. Unipile v2 has one global API (`https://api.unipile.com/v2`), so there is no DSN; set `UNIPILE_V2_BASE_URL` only if Unipile gives you a different origin. The v1 settings `UNIPILE_API_KEY` and `UNIPILE_DSN` are no longer read.

At least one connected LinkedIn account must have a running Sales Navigator product for search. To see which accounts Unipile will rotate:

```bash
npm run accounts
```

Seats marked `SN` have `metadata.products_connection_status.sales_navigator` = `running`. Locked, disconnected and errored accounts are skipped.

## Extract

```bash
npm run extract -- --url "https://www.linkedin.com/sales/search/people?..." --count 50
npm run extract -- --url "https://www.linkedin.com/sales/search/company?..." --count 50
```

Omit `--count` to page through everything LinkedIn returns for that query:

```bash
npm run extract -- --url "https://www.linkedin.com/sales/search/people?..."
```

Unipile v2 returns at most **50 results per request** for a Sales Navigator URL search, so the CLI pages by offset, 50 at a time. LinkedIn still caps a single Sales Navigator search at **2,500 people** or **1,000 companies**, even if `unipile_total_count` (Unipile's `total_count`) is higher; the CLI stops there. JSON is written to `output/people-<timestamp>.json` or `output/companies-<timestamp>.json` with the same fields as before the v2 move. Pass `--include-raw` to keep Unipile's original item payload.

Each search page waits a random 2.5–6.5s (plus an occasional longer pause) so pagination does not look like a tight loop. Override with `DELAY_MIN_MS` / `DELAY_MAX_MS`.

Unipile v2 also rate-limits each route per LinkedIn account (by default 100 calls a day, 10 a minute). A `429` with a short `Retry-After` is waited out on the same account; a longer one (more than `MAX_RETRY_AFTER_SECONDS`, default 120) moves that kind of call to the next seat for the rest of the run.

## Company profiles

After a company (or people) extract, fetch full LinkedIn company profiles and merge them into a new JSON file:

```bash
npm run company-profile -- --from output/companies-<timestamp>.json
npm run company-profile -- --id 7944994
npm run company-profile -- --id unipile
```

People extracts attach `company_profile` on each person that has a `company_id`. Companies get website, location, headcount, and extra firmographic fields filled in. Output is `output/companies-profiles-<timestamp>.json`.

## Job postings

After extract or company-profile, fetch classic LinkedIn jobs for each company id:

```bash
npm run jobs -- --from output/companies-<timestamp>.json
npm run jobs -- --from output/companies-profiles-<timestamp>.json
```

One classic job search per company, paged by offset (50 per request) until the search runs out. Pass `--count N` to cap jobs per company. Jobs are attached as `jobs` on company items (or `company_profile.jobs` on people). Output is `output/companies-jobs-<timestamp>.json`.

## Connect accounts

Send a colleague one link. They open it, sign in, and their LinkedIn seat joins the Unipile v2 application.

```bash
npm run connect
npm run connect -- --label "ali"
```

This starts a local hook and opens a free cloudflared quick tunnel (no Cloudflare account), then prints a `https://<random>.trycloudflare.com/connect` URL plus a ready-to-paste WhatsApp message. cloudflared is downloaded once into `.cache/` if it is not already on your PATH; set `CLOUDFLARED_BIN` to point at your own copy.

Why a hook rather than a bare Unipile link: each hosted-auth wizard is meant for one person and expires (after `--hours`, default 2). The hook mints a fresh wizard per visitor, so the same URL keeps working for everyone you send it to.

The shared URL first serves a plain landing page with a Continue button. Only that tap mints a wizard, so a chat app fetching the URL to build a link preview cannot burn one.

How the hook learns who connected (Unipile v2 has no `notify_url` callback):

- Each wizard's `redirect_uri` is the hook's own `/done` page, with a one-off `state`. When the colleague finishes, Unipile sends their browser back with `account_id` and that `state` (or `error_title` on failure). The hook only trusts a `state` it minted, then shows a confirmation (or failure) page. This is why the hook needs a public URL: the colleague's browser has to reach it.
- While any wizard it handed out is still valid, the hook also checks `GET /v2/accounts` every 30s (`CONNECT_POLL_SECONDS`) for an account that was not there before, which catches people who close the tab before the redirect.

Either way the terminal prints `OK <label> connected - account_id ...` once per account and appends a row to `output/connections.jsonl`.

Two caveats: the tunnel hostname is random and changes on every restart, and the link only works while the process runs. Ctrl+C to stop.

Other modes:

```bash
npm run connect -- --direct      # one raw wizard URL, no server, no tunnel
npm run connect -- --no-tunnel   # hook only, behind your own CONNECT_HOOK_PUBLIC_URL
```

`--direct` has no hook to come back to, so the browser lands on `CONNECT_DIRECT_REDIRECT_URL` (default `https://www.linkedin.com/`) and nothing is reported; run `npm run accounts` afterwards to see the new account.

Set `CONNECT_HOOK_TOKEN` to require `?t=<token>` on the shared link. `--providers` takes Unipile v2 provider names (`linkedin` is the default; any case is accepted). `connect-link` and `connect-hook` still work as aliases.

## Tests

```bash
npm test
```

Offline only: canned Unipile v2 responses go through the normaliser, the request builder and the connect hook with `fetch` stubbed, so nothing reaches Unipile.

## Claude Code

`/extract-leads <url> [count]` runs the extract CLI. Omit count to fetch every page Unipile returns.

`/get-company-profile <extract.json|id>` enriches that extract (or looks up one company).

`/get-job-postings <extract-or-profiles.json>` attaches classic LinkedIn job postings for each company.

`/get-connect-link` starts the tunneled connect hook and gives you the WhatsApp link. `/get-connect-link direct` mints a single raw wizard URL instead.
