/**
 * Refuses to publish while a dependency points at a local path.
 *
 * While co-developing a dependency, `package.json` may point it at a local copy
 * (`link:` / `file:` / `portal:`, e.g. `"@marianmeres/send-email": "link:../send-email"`)
 * and `jsr.json` may map it to `../send-email/src/mod.ts`. Neither `pnpm publish` nor
 * `deno publish --dry-run` stops that, but the published package would be broken.
 * `prepublishOnly`, `publish:jsr` and the release's `--before-bump` run this first.
 *
 *   node scripts/preflight-publish.ts
 *
 * Repo tool, Node only (nothing here is shipped).
 */

import { readFileSync } from "node:fs";
import { exit } from "node:process";

const ROOT = new URL("../", import.meta.url);

function readJson(name: string): Record<string, unknown> {
	return JSON.parse(readFileSync(new URL(name, ROOT), "utf8")) as Record<
		string,
		unknown
	>;
}

const local: string[] = [];

const pkg = readJson("package.json");
for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
	const deps = (pkg[field] ?? {}) as Record<string, string>;
	for (const [name, spec] of Object.entries(deps)) {
		if (/^(link|file|portal|workspace):/.test(spec)) {
			local.push(`package.json ${field}: ${name} → ${spec}`);
		}
	}
}

const jsr = readJson("jsr.json");
for (const [name, target] of Object.entries(
	(jsr.imports ?? {}) as Record<string, string>,
)) {
	if (target.startsWith("./") || target.startsWith("../") || target.startsWith("/")) {
		local.push(`jsr.json imports: ${name} → ${target}`);
	}
}

if (local.length > 0) {
	console.error("Refusing to publish: dependencies point at local paths:");
	for (const line of local) console.error(`  ${line}`);
	console.error("Point them at registry ranges (npm semver, jsr: specifiers) first.");
	exit(2);
}
console.log("preflight ok: no local-path dependencies");
