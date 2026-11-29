/**
 * JSR entry point for `@marianmeres/bulk-email`: library + CLI.
 *
 * Re-exports the runtime-agnostic core from {@link "./mod.ts"} plus the
 * directory helpers from {@link "./campaign-fs.ts"}, and — when run directly —
 * the CLI:
 *
 * ```bash
 * deno run -A jsr:@marianmeres/bulk-email send ./my-campaign
 * deno run -A jsr:@marianmeres/bulk-email status ./my-campaign
 * ```
 *
 * Importing this module as a dependency has no side effects: `import.meta.main`
 * is `false`, so the CLI module (loaded lazily below) is never pulled in.
 *
 * The npm package does not ship this file: its `.` export is {@link "./mod.ts"},
 * its `./fs` export {@link "./campaign-fs.ts"}, and its `bulk-email` bin `bin.ts`.
 *
 * @module
 */

import process from "node:process";

export * from "./mod.ts";
export * from "./campaign-fs.ts";

// Run as a CLI only when this module is the program entrypoint.
if (import.meta.main) {
	const { runCli } = await import("./cli.ts");
	process.exitCode = await runCli(process.argv.slice(2));
}
