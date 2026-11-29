# @marianmeres/bulk-email — Agent Guide

Folder-driven, idempotent mail-merge for **small** lists (single digits to low
tens): plain-text templates + CSV + `.env` in one directory, serial sends with a
delay, an append-only JSONL ledger that makes re-runs safe. Library + CLI.

## Quick Reference

- **Stack:** TypeScript (erasable-only), Node LTS (`.node-version`), pnpm, `node:test`,
  Biome. Runtime deps: `@marianmeres/{send-email,interpolate,parse-csv,parse-boolean,
  cli-status-line}`.
- **Install:** `pnpm install` | **Test:** `pnpm test` (offline — includes a fake local
  SMTP server) | **Check all:** `pnpm run ci` | **Build:** `pnpm run build`
- **Distribution:** one source, two registries. npm gets `dist/` (ESM + `.d.ts`): the
  core at `.` (`mod.ts`), the directory helpers at `./fs` (`campaign-fs.ts`), the
  `bulk-email` bin (`bin.ts`). JSR (`jsr.json`) gets the `.ts` source with `main.ts`
  as its export (core + directory helpers + CLI via `import.meta.main`), for the Deno
  consumers (`deno run -A jsr:@marianmeres/bulk-email`).
- **Deno lane** (JSR only): `pnpm run test:deno` (suite on Deno, CLI e2e through
  `main.ts`), `pnpm run jsr:check` (publish dry run). Not in CI; `publish:jsr` runs
  `test:deno` first.
- **Publish guard:** `pnpm run preflight` **refuses** while a dependency points at a
  local path (`link:`/`file:` in `package.json`, `./`/`../` in `jsr.json` `imports`);
  `prepublishOnly`, `publish:jsr` and the release's `--before-bump` run it. Use local
  paths only while co-developing a dependency.

## Architecture

```
recipients.csv ──parseRecipients──▶ Recipient[] ─┐
subject/body   ──(templates)──────────────────────┼─▶ planCampaign ──▶ Plan ──▶ runPlan ──▶ transport.send()
log.jsonl      ──loadLedgerState──▶ LedgerState ──┘        ▲                       │
                                                            │                       └──▶ appendLedger (sending → sent|error)
.env + process env ──resolveCampaignSettings / resolveSmtpOptions (send-email)
```

- **Core** (`mod.ts`, npm `.`): `types`, `recipients`, `template`, `ledger`,
  `settings`, `plan`, `run`. Pure or I/O-injected (`appendLedger`, `sleep`, `now`,
  `random`, `transport`).
- **Directory layer** (`campaign-fs.ts`, npm `./fs`): `node:fs` / `node:path` /
  `util.parseEnv`. **CLI** (`cli.ts`): `runCli(args, io)`, all side effects injectable
  via `CliIo`. Entries: `bin.ts` (npm bin), `main.ts` (JSR).
- **Deps:** `@marianmeres/send-email` (transport + `SMTP_*` env vocabulary),
  `@marianmeres/interpolate` (templating), `@marianmeres/parse-csv` (CSV),
  `@marianmeres/parse-boolean` (boolean settings, strict mode),
  `@marianmeres/cli-status-line` (CLI only).

## Project Structure

```
src/
  types.ts        all public types, ConfigError, DEFAULT_SETTINGS
  recipients.ts   parseRecipients, normalizeEmail, isPlausibleEmail
  template.ts     extract*Variables, assertStrictVariablesHaveColumns,
                  findEmptyStrictVariables, renderEmail
  ledger.ts       parse/serialize JSONL, buildLedgerState (sent › dangling › errors)
  settings.ts     resolveCampaignSettings (SMTP_FROM, SMTP_REPLY_TO, BCC, DELAY_MS, MAX_ATTEMPTS,
                  PREVENT_THREADING)
  plan.ts         planCampaign — statuses pending|retry|sent|gave-up|data-error|unknown
  run.ts          runPlan (serial loop), selectQueue, jitter, defaultSleep; PREVENT_THREADING
                  headers (on unless preventThreading === false) are made per send here, not
                  in renderEmail (which stays pure)
  campaign-fs.ts  loadCampaign, loadLedger, createLedgerAppender, loadCampaignEnv, CAMPAIGN_FILES
  cli.ts          runCli — send | preview | status | verify | help | version
  version.ts      VERSION constant (written by scripts/sync-version.ts)
  mod.ts          npm "." (core)    bin.ts  npm bin    main.ts  JSR entry (not built for npm)
tests/
  *.test.ts       one per module; cli.test.ts uses injected io; e2e-smtp.test.ts runs the
                  real nodemailer transport against tests/_fake-smtp.ts (node:net, port 0)
  cli.e2e.test.ts spawns the CLI: strict flags, .env, SIGINT, real SMTP, clean exit;
                  CLI_RUNTIME=deno runs main.ts on Deno instead
  version.test.ts src/version.ts === package.json version
  _fixture.ts     temp campaign dir builder
scripts/
  smoke-npm.ts          packs + installs the npm tarball, runs the bin and both exports
  sync-version.ts       release --before-commit hook: package.json → src/version.ts
  preflight-publish.ts  refuses to publish with local-path dependencies
examples/campaign/      runnable sample campaign (.env.example inside)
```

## Critical Conventions (hard invariants — enforce in review)

1. **Idempotency is the product.** Ledger key = normalized email. `sent` is final,
   whatever else the ledger says. Never key on template content. Never auto-retry an
   `unknown` (dangling `sending`) — a human resolves it.
2. **Write `sending` before `send()`, `sent`/`error` after.** Do not reorder; do not
   batch ledger writes. A crash must leave `unknown`, never a silent resend.
3. **Fail before spending.** Sender, every queued render, `verify()` — all before the
   first ledger write. Config problems are `ConfigError` → exit `2`, before the prompt.
4. **Strict variables by default.** A reference without a fallback operator must be a
   CSV column and non-empty per row. Keep `extractTemplateVariables` in sync with
   interpolate's grammar (`$$` escape, `${key}` literal-key-wins rule, uppercase-only
   unbraced names).
5. **Runtime policy:** Node at the keyboard and in production, npm as the registry. No
   `Deno.*`, `Bun.*`, `jsr:` / `npm:` specifiers or `@std/*` in source (`jsr.json`
   `imports` maps the deps for JSR). `node:*` only where web standards don't reach,
   imported explicitly — Deno runs them too, which keeps the JSR CLI working.
6. **Core stays runtime-agnostic.** Nothing in `mod.ts`'s import graph may touch
   `node:*` or `cli-status-line`; `scripts/smoke-npm.ts` fails the build if it does.
   File I/O goes in `campaign-fs.ts`, process concerns in `cli.ts`.
7. **The CLI is the only layer that reads the ambient env / `.env`.** Library functions
   take an `EnvGetter`. `.env` is parsed by `util.parseEnv` (no `${VAR}` expansion),
   read through `TextDecoder` so a leading BOM is dropped.
8. **`runCli` never calls `process.exit`** (except through injectable `exit` on the
   second Ctrl-C); `bin.ts` / `main.ts` set `process.exitCode`. All side effects go
   through `CliIo` so tests stay hermetic and offline. Flags are strict (`parseArgs`):
   an unknown flag is exit `2`, never ignored.
9. **Secrets are never logged**; no `--user`/`--pass` flags. `SMTP_*` names are
   `send-email`'s — do not invent parallel ones.
10. **Explicit return types + JSDoc on every exported symbol** (JSR slow-type checks,
    `pnpm run jsr:check`).
11. Malformed ledger line → `ConfigError`, never skip-and-continue.
12. **Erasable TypeScript**: no `enum`, `namespace`, constructor parameter properties;
    `import type` for types; explicit `.ts` import extensions. `pnpm run typecheck` is
    the only type gate (Node strips types, never checks).
13. **Version**: `package.json` is the manifest of record; `jsr.json` has no `version`
    (`--set-version` at publish). `src/version.ts` follows it via the release hook.

## Before Making Changes

- [ ] New core file? Export it from `mod.ts`; keep it free of `node:*` (smoke checks).
- [ ] Touching the ledger format? Keep old lines parseable; extra keys are ignored by design.
- [ ] Changing a status or precedence in `plan.ts`? Update the table in README + API.md
      and `formatItemDetail` in `cli.ts`.
- [ ] CLI change: `HELP` in `src/cli.ts`, README "CLI usage", API.md "CLI", a unit
      and/or e2e test.
- [ ] `pnpm run format`, then `pnpm run ci`. Touching the CLI or the JSR surface: also
      `pnpm run test:deno` and `pnpm run jsr:check`.
- [ ] Public API changed? Update [README.md](README.md) and [API.md](API.md).

## Documentation

- [README.md](README.md) — human overview, campaign layout, CLI walkthrough, env table.
- [API.md](API.md) — full library + CLI reference.
- [examples/campaign](examples/campaign) — copy-and-edit starting point.
