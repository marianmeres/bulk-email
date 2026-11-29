/**
 * `@marianmeres/bulk-email` — runtime-agnostic core (the npm package's `.` entry).
 *
 * Everything here is pure or I/O-injected: parse a CSV string, extract and
 * check template variables, parse/serialize the JSONL ledger, reconcile a
 * campaign against the ledger into a plan, and run that plan through a
 * `@marianmeres/send-email` transport. Reading a campaign *directory* (`node:fs`)
 * lives in {@link "./campaign-fs.ts"} (npm `./fs`; part of JSR's `.`), the CLI in
 * `cli.ts` (the npm `bulk-email` bin; JSR's `.` run as a program).
 *
 * ```ts
 * import { loadLedgerState, parseRecipients, planCampaign, runPlan } from "@marianmeres/bulk-email";
 * ```
 *
 * @module
 */

export * from "./types.ts";
export * from "./recipients.ts";
export * from "./template.ts";
export * from "./ledger.ts";
export * from "./settings.ts";
export * from "./plan.ts";
export * from "./run.ts";
