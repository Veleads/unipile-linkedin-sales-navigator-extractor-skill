---
description: Start the tunneled Unipile connect hook and get a WhatsApp-ready link, or mint one direct wizard URL
argument-hint: "[name | direct]"
---

Get a Unipile **connect account** link for **$ARGUMENTS**.

Do not curl Unipile. Do not print `UNIPILE_V2_API_KEY` or the `CONNECT_HOOK_TOKEN` value.

The CLI uses Unipile v2 hosted auth: each wizard's `redirect_uri` is the hook's own `/done` page, so the colleague's browser comes back to the hook when they finish, and the hook also polls Unipile's account list while a wizard is outstanding. There is no webhook to set up.

## Tunneled link (default)

If `$ARGUMENTS` is empty or is a person's name/label (not `direct`):

From the project root:

```bash
npm run connect
```

If a name/label was given:

```bash
npm run connect -- --label "<label>"
```

**Long-lived — run it in the background** and wait for the `Share:` line. First run downloads cloudflared into `.cache/`, which is expected.

Then report:

- The `Share:` URL
- The `WhatsApp:` block verbatim
- That the link is live only while the process runs, and the hostname changes on restart

Leave it running. When someone completes the wizard it prints `OK <name> connected - account_id <id>` (from the redirect, or within about 30s from the account poll if they closed the tab) — relay that.

## Direct one-shot URL

If `$ARGUMENTS` is `direct`, or the user wants a single URL with no running process:

```bash
npm run connect -- --direct
```

Print the wizard URL and the WhatsApp message. Say that it is for one person and expires after `--hours` (default 2), so it should be sent immediately and not forwarded to a second person. Nothing reports back in this mode: after they finish, their browser lands on LinkedIn, and `npm run accounts` shows whether the account arrived.
