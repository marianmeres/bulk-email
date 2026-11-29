# @marianmeres/bulk-email

[![NPM](https://img.shields.io/npm/v/@marianmeres/bulk-email)](https://www.npmjs.com/package/@marianmeres/bulk-email)
[![JSR](https://jsr.io/badges/@marianmeres/bulk-email)](https://jsr.io/@marianmeres/bulk-email)
[![License](https://img.shields.io/npm/l/@marianmeres/bulk-email)](LICENSE)

Send one hand-written email to a short list of people — from a **folder of plain
text files**, safely, one message at a time.

A campaign is a directory: a subject, a body, a CSV of recipients, an `.env`
with your SMTP settings. The tool interpolates the templates per row, sends
serially with a delay, and keeps an append-only ledger so that **re-running is
always safe**: nobody who has been sent is ever sent again, only failures are
retried, and only up to a limit.

Built for personal outreach at the scale of single digits to low tens of
messages. Not a newsletter system: no HTML editor, no tracking, no queue, no
database.

- **Idempotent by construction** — `log.jsonl` is the source of truth; a
  recipient marked `sent` is final. An interrupted send is flagged `unknown` and
  never silently retried.
- **Fails before it spends** — sender, every template render, and the SMTP
  handshake are all checked before the first message goes out.
- **Strict variables** — a `${NAME}` that is blank for a row blocks that row
  instead of sending "Dear ,".
- **Serial with jitter** — one connection, one message at a time, a configurable
  pause in between.
- **Ctrl-C safe** — the first press finishes the in-flight send and writes the
  ledger; the second quits.
- Library + CLI. SMTP via [`@marianmeres/send-email`](https://www.npmjs.com/package/@marianmeres/send-email),
  templating via [`@marianmeres/interpolate`](https://www.npmjs.com/package/@marianmeres/interpolate),
  CSV via [`@marianmeres/parse-csv`](https://www.npmjs.com/package/@marianmeres/parse-csv),
  progress via [`@marianmeres/cli-status-line`](https://www.npmjs.com/package/@marianmeres/cli-status-line).

## Installation

```bash
# Run the CLI with no install
npx @marianmeres/bulk-email --help

# Or install it as a command
npm install -g @marianmeres/bulk-email

# As a library
npm install @marianmeres/bulk-email

# Deno (JSR)
deno add jsr:@marianmeres/bulk-email
```

> Both registries ship the library and the CLI. The npm package needs Node >= 24.12;
> on Deno the CLI runs as `deno run -A jsr:@marianmeres/bulk-email …`.

## A campaign directory

```
2026-09-outreach/
  .env              SMTP_* + SMTP_FROM, optionally SMTP_REPLY_TO, BCC, DELAY_MS,
                    MAX_ATTEMPTS, PREVENT_THREADING
  subject.txt       Following up on our call about ${TOPIC}
  body.txt          Dear ${TITLE:-Mx.} ${NAME}, thank you for taking the time to talk ${WHEN}. …
  body.html         (optional) HTML alternative, same variables
  recipients.csv    EMAIL,NAME,TITLE,WHEN,TOPIC
                    alice@example.com,Alice,,on Tuesday,your onboarding
                    bob@example.com,Bob,Dr.,yesterday,the pricing options
  log.jsonl         written by the tool
```

Every CSV column is a template variable (`${NAME}`, `$NAME`). `EMAIL` is
required and is the recipient. A variable used **without a fallback** is strict:
it must be a column, and must be non-empty for every row that is sent. Use
`${TITLE:-Mx.}` to make one optional. Full syntax: see
[interpolate](https://www.npmjs.com/package/@marianmeres/interpolate).

The `.env` is optional per campaign — process env always wins, and `--env-file`
points at a shared file when you don't want credentials next to templates. It is
parsed by the rules of Node's own `--env-file` (`util.parseEnv`): `#` comments, an
optional `export`, single, double or backtick quotes, and no `${VAR}` expansion, so a
`$` in a password needs no escaping. See [.env.example](.env.example) and the runnable
[examples/campaign](examples/campaign).

## CLI usage

```bash
# What would happen? (nothing is sent, no SMTP needed)
bulk-email status ./2026-09-outreach
bulk-email preview ./2026-09-outreach --to bob@example.com
bulk-email send ./2026-09-outreach --dry-run

# Check the SMTP credentials without sending
bulk-email verify ./2026-09-outreach

# Send to yourself first, look at it in your inbox …
bulk-email send ./2026-09-outreach --only me@example.com

# … then send the rest. Already-sent recipients are skipped automatically.
bulk-email send ./2026-09-outreach
```

`send` prints the plan and asks for confirmation (`-y` skips it; a non-terminal
without `-y` refuses). While running, a status line shows progress and a line
per recipient is printed above it:

```
Campaign: /…/2026-09-outreach
Recipients: 12 — 3 sent, 8 pending, 1 data-error
Send 8 emails as "Your Name <you@example.com>" via smtp.example.com:587? [y/N] y
✓ 1/8 alice@example.com  Following up on our call about your onboarding  (<id@example.com>)
✗ 2/8 bob@example.com  attempt 1: 451 4.7.0 Try again later
⠹ 0:14 · 1✓ 1✗ next: carol@example.com waiting 9 s
```

Re-run later: the failed one is retried (up to `MAX_ATTEMPTS`, default 3), the
sent ones are not touched. `status` shows where everyone stands:

| Status       | Meaning                                 | Next run |
| ------------ | --------------------------------------- | -------- |
| `pending`    | never attempted                         | sends    |
| `retry`      | failed before, under the attempt limit  | sends    |
| `sent`       | accepted by the SMTP server             | skips    |
| `gave-up`    | failed `MAX_ATTEMPTS` times             | skips    |
| `data-error` | a strict variable is blank for this row | skips    |
| `unknown`    | interrupted mid-send; outcome unknown   | skips    |

To force anything, edit `log.jsonl`: delete a recipient's lines and they are
`pending` again. The ledger is plain JSON lines, one per event.

Flags are strict: an unknown option (a typo like `--dryrun`) or a flag missing its
value is a usage error, never silently ignored. Exit codes: `0` ok, `1` runtime
failure (including any failed send), `2` usage/config error. See
[API.md](API.md#cli) for every flag.

## Environment

Read from `<dir>/.env` (or `--env-file`), overridden by the process env.

| Variable            | Required | Notes                                                                                                                                                                                                                                                                   |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMTP_HOST`         | to send  | SMTP server. Plus `SMTP_PORT` (587), `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SERVERNAME`, `SMTP_TLS_REJECT_UNAUTHORIZED`, timeouts — exactly as in [send-email](https://www.npmjs.com/package/@marianmeres/send-email).                                          |
| `SMTP_FROM`         | to send  | Sender, e.g. `Name <addr@example.com>`.                                                                                                                                                                                                                                 |
| `SMTP_REPLY_TO`     | no       | Reply-To header.                                                                                                                                                                                                                                                        |
| `BCC`               | no       | Added to every message — e.g. yourself, for a copy.                                                                                                                                                                                                                     |
| `DELAY_MS`          | no       | Pause between sends, ± 20 % jitter. Default `10000`.                                                                                                                                                                                                                    |
| `MAX_ATTEMPTS`      | no       | Failed attempts before giving up on a recipient. Default `3`.                                                                                                                                                                                                           |
| `PREVENT_THREADING` | no       | Every message gets a unique `References` and `X-Entity-Ref-ID` header, so Gmail does not group same-subject messages from you into one conversation (your `BCC` copies, a test send to several of your own addresses). Default `true`; set `false` to let sends thread. |

## Library usage

The package root is the runtime-agnostic core: pure or I/O-injected, no file system.
The directory helpers (`node:fs`) are the `./fs` export. On JSR the root entry carries
both.

```ts
import { planCampaign, resolveCampaignSettings, runPlan } from "@marianmeres/bulk-email";
import {
	createLedgerAppender,
	loadCampaign,
	loadCampaignEnv,
	loadLedger,
} from "@marianmeres/bulk-email/fs";
import { createNodemailerTransport, resolveSmtpOptions } from "@marianmeres/send-email";

const dir = "./2026-09-outreach";
const env = await loadCampaignEnv(dir);
const settings = resolveCampaignSettings(env);
const campaign = await loadCampaign(dir);
const plan = planCampaign(campaign, await loadLedger(dir), settings.maxAttempts);

console.log(plan.counts); // { pending: 8, sent: 3, … }

const summary = await runPlan(plan, campaign.templates, {
	transport: createNodemailerTransport(resolveSmtpOptions(env)),
	settings,
	appendLedger: createLedgerAppender(dir),
	onEvent: (e) => console.log(e.type, "email" in e ? e.email : ""),
});
```

## API

See [API.md](API.md) for the complete library and CLI reference.

## Development

Node LTS (`.node-version`), pnpm, Biome, `node:test`. The source is erasable-only
TypeScript that Node runs directly; `dist/` is built only for publishing to npm. JSR is
served the `.ts` source (`jsr.json`).

| Command                             | Does                                                          |
| ----------------------------------- | ------------------------------------------------------------- |
| `pnpm install`                      | installs the dev tooling                                      |
| `pnpm test` / `pnpm run test:watch` | `node --test` over `tests/**/*.test.ts` (offline)             |
| `pnpm run test:deno`                | the same suite on Deno, the CLI e2e run through the JSR entry |
| `pnpm run typecheck`                | `tsc --noEmit` over `src`, `tests` and `scripts`              |
| `pnpm run lint` / `pnpm run format` | `biome check .` read-only / with `--write`                    |
| `pnpm run ci`                       | typecheck + lint + test + smoke, what CI runs                 |
| `pnpm run build`                    | `tsc -p tsconfig.build.json` → `dist/`                        |
| `pnpm run smoke`                    | builds, packs and runs the npm tarball in a temp project      |
| `pnpm run jsr:check`                | `deno publish --dry-run` with the `package.json` version      |
| `pnpm run preflight`                | refuses while a dependency points at a local path             |
| `pnpm run rp` / `pnpm run rpm`      | patch / minor release, then publish to npm and JSR            |

## License

[MIT](LICENSE)
