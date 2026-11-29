---
description: Extract people or companies from a Sales Navigator search URL via Unipile
argument-hint: <sales-navigator-url> [count]
---

Extract **$ARGUMENTS** from Sales Navigator via Unipile.

Parse `$ARGUMENTS` as `<url> [count]`. Count is optional. The URL is either a people or company search; the CLI infers which.

## Run

From the project root:

If a count was given:

```bash
npm run extract -- --url "<url>" --count <count>
```

If no count was given, omit `--count` so the CLI pages through every result LinkedIn serves:

```bash
npm run extract -- --url "<url>"
```

The CLI uses Unipile v2: 50 results per request (offset paging), with human-like delays between pages. Do not call Unipile with curl. Do not skip or shorten the CLI's delays.

The CLI loads connected LinkedIn accounts from Unipile and round-robins the Sales Navigator seats. Do not ask for an account id. If it says `UNIPILE_V2_API_KEY` is missing, ask the user to set it in `.env` (a Service Key of the Unipile v2 application; there is no DSN). Never print the key.

## After it finishes

- Print the output JSON path the CLI wrote
- Print `returned` vs `requested` vs `unipile_total_count` (`requested` is `null` when fetching all pages)
- If a `--count` was given and it stopped short, say whether the search ran out of results or Unipile errored
- LinkedIn caps a single Sales Navigator search at 2,500 people or 1,000 companies even if `unipile_total_count` (Unipile's `total_count`) is higher; the CLI stops there, and that is expected, not an error
- Do not dump the full lead list into chat unless asked
