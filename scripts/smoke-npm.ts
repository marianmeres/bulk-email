/**
 * Smoke-tests the built npm package (`pnpm run smoke`, or
 * `node scripts/smoke-npm.ts` after `pnpm run build`).
 *
 * `pnpm pack`s the repo root - the tarball `pnpm publish` would upload - and in a
 * throw-away project under the OS temp dir installs it with npm, as a consumer gets
 * it, then on Node:
 *
 *  1. checks the installed package.json (the `.` and `./fs` exports and their files,
 *     the `bulk-email` bin, the runtime dependencies, `engines.node`), that the tarball
 *     carries `dist/` without the JSR-only `main.js` and without any repo-only
 *     directory, and that the `.` export's own module graph imports no `node:*`
 *     builtin and not the CLI's `cli-status-line` - the core stays runtime-agnostic;
 *  2. runs the installed `bulk-email` bin on a scratch campaign: `--version`,
 *     `status --json` and `send --dry-run --json` - the suite runs `src/*.ts`, so only
 *     here does the CLI run from `dist/*.js`, through npm's bin link;
 *  3. imports both exports: plans the same campaign through the library.
 *
 * Repo tool, Node only (nothing here is shipped).
 */

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PKG = "@marianmeres/bulk-email";
const BIN = "bulk-email";

/** Repo directories the published tarball must not carry. */
const REPO_ONLY = ["src", "tests", "scripts", "examples", "tmp", "node_modules"];

/** What the package imports at runtime (the CLI included). */
const RUNTIME_DEPS = [
	"@marianmeres/cli-status-line",
	"@marianmeres/interpolate",
	"@marianmeres/parse-boolean",
	"@marianmeres/parse-csv",
	"@marianmeres/send-email",
];

/** Step 3: a library consumer of both exports. */
const LIBRARY = `
import assert from "node:assert/strict";
import { planCampaign, ConfigError } from "${PKG}";
import { loadCampaign, loadLedger, CAMPAIGN_FILES } from "${PKG}/fs";

const campaign = await loadCampaign("campaign");
const plan = planCampaign(campaign, await loadLedger("campaign"), 3);
assert.deepEqual(plan.items.map((i) => [i.recipient.email, i.status]), [
	["a@x.com", "pending"],
	["b@x.com", "pending"],
]);
assert.equal(CAMPAIGN_FILES.ledger, "log.jsonl");
assert.equal(typeof ConfigError, "function");
console.log("smoke: the library (. and ./fs) loads and plans the campaign");
`;

type Manifest = {
	name?: string;
	version?: string;
	exports?: Record<string, Record<string, string>>;
	bin?: Record<string, string>;
	dependencies?: Record<string, string>;
	engines?: Record<string, string>;
};

function run(cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv): string {
	console.log(`smoke: $ ${[cmd, ...args].join(" ")}`);
	return execFileSync(cmd, args, {
		cwd,
		env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "inherit"],
	});
}

function check(condition: unknown, what: string): asserts condition {
	if (!condition) throw new Error(`smoke: ${what}`);
}

/**
 * Every module reachable from `entry` by relative import; fails on a `node:*` or a
 * `cli-status-line` import.
 */
function checkCoreGraph(entry: string): number {
	const seen = new Set<string>();
	const visit = (file: string) => {
		if (seen.has(file)) return;
		seen.add(file);
		const source = readFileSync(file, "utf8");
		for (const [, spec] of source.matchAll(
			/(?:import|export)[^"']*?from\s*["']([^"']+)["']/g,
		)) {
			check(spec, `unparsable import in ${file}`);
			check(
				!spec.startsWith("node:") && !spec.includes("cli-status-line"),
				`${file} imports ${spec}: the core must stay runtime-agnostic`,
			);
			if (spec.startsWith(".")) visit(resolve(dirname(file), spec));
		}
	};
	visit(entry);
	return seen.size;
}

function checkInstalledManifest(dir: string): Manifest {
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
	check(pkg.name === PKG, `installed package is "${pkg.name}", expected "${PKG}"`);
	const exportKeys = Object.keys(pkg.exports ?? {});
	check(
		JSON.stringify(exportKeys) === JSON.stringify([".", "./fs"]),
		`exports keys are ${JSON.stringify(exportKeys)}`,
	);
	for (const key of exportKeys) {
		for (const kind of ["types", "import"]) {
			const file = pkg.exports?.[key]?.[kind];
			check(
				file && existsSync(join(dir, file)),
				`exports["${key}"].${kind} does not exist: ${file}`,
			);
		}
	}
	const bin = pkg.bin?.[BIN];
	check(bin && existsSync(join(dir, bin)), `bin "${BIN}" does not exist: ${bin}`);
	const deps = Object.keys(pkg.dependencies ?? {}).sort();
	check(
		JSON.stringify(deps) === JSON.stringify(RUNTIME_DEPS),
		`dependencies are ${JSON.stringify(deps)}`,
	);
	check(typeof pkg.engines?.node === "string", "engines.node missing");
	check(
		!existsSync(join(dir, "dist", "main.js")),
		"the tarball carries the JSR-only main.js",
	);
	for (const name of REPO_ONLY) {
		check(!existsSync(join(dir, name)), `the tarball carries "${name}/"`);
	}
	const core = pkg.exports?.["."]?.import;
	check(core, 'exports["."].import missing');
	const modules = checkCoreGraph(join(dir, core));
	console.log(
		`smoke: ${pkg.name}@${pkg.version} - bin ${BIN}, ${deps.length} dependencies, ` +
			`engines.node ${pkg.engines?.node}, "." graph: ${modules} modules, no node:*`,
	);
	return pkg;
}

check(
	existsSync(join(ROOT, "dist", "mod.js")) && existsSync(join(ROOT, "dist", "bin.js")),
	"dist/ is missing - run `pnpm run build` first",
);

const project = mkdtempSync(join(tmpdir(), "bulk-email-npm-smoke-"));
try {
	writeFileSync(
		join(project, "package.json"),
		JSON.stringify({ name: "bulk-email-npm-smoke", private: true, type: "module" }),
	);
	const packDir = join(project, "pack");
	mkdirSync(packDir);
	run("pnpm", ["pack", "--pack-destination", packDir], ROOT);
	const tarballs = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
	const [tarball] = tarballs;
	check(
		tarballs.length === 1 && tarball,
		`expected one tarball, got ${JSON.stringify(tarballs)}`,
	);

	run(
		"npm",
		[
			"install",
			"--no-audit",
			"--no-fund",
			"--loglevel=error",
			join(packDir, tarball),
		],
		project,
	);
	const pkg = checkInstalledManifest(join(project, "node_modules", PKG));

	// A scratch campaign; its .env is all the CLI reads (the caller's campaign
	// settings are filtered out of the environment).
	const campaign = join(project, "campaign");
	mkdirSync(campaign);
	writeFileSync(join(campaign, "subject.txt"), "Hello ${NAME}");
	writeFileSync(join(campaign, "body.txt"), "Dear ${NAME},\n\nhi.\n");
	writeFileSync(
		join(campaign, "recipients.csv"),
		"EMAIL,NAME\na@x.com,Alice\nb@x.com,Bob\n",
	);
	writeFileSync(join(campaign, ".env"), "SMTP_FROM=Smoke <smoke@example.com>\n");
	const env = Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) => !/^(SMTP_|BCC$|DELAY_MS$|MAX_ATTEMPTS$|PREVENT_THREADING$)/.test(k),
		),
	);

	// The bin, as `npx @marianmeres/bulk-email` / an installed `bulk-email` runs it.
	const bin = join(project, "node_modules", ".bin", BIN);
	const version = run(bin, ["--version"], project, env).trim();
	check(
		version === pkg.version,
		`--version printed "${version}", expected "${pkg.version}"`,
	);
	const status = JSON.parse(run(bin, ["status", "campaign", "--json"], project, env));
	check(
		status.ok === true && status.counts.pending === 2,
		`status --json printed ${JSON.stringify(status)}`,
	);
	const sent = JSON.parse(
		run(bin, ["send", "campaign", "--dry-run", "--json"], project, env),
	);
	check(
		sent.ok === true && sent.dryRun === true && sent.sent === 2,
		`send --dry-run --json printed ${JSON.stringify(sent)}`,
	);
	check(!existsSync(join(campaign, "log.jsonl")), "the dry run wrote a ledger");
	console.log("smoke: the bin runs from dist/ (--version, status, send --dry-run)");

	writeFileSync(join(project, "library.mjs"), LIBRARY);
	process.stdout.write(run(process.execPath, ["library.mjs"], project));
	console.log("smoke: OK");
} finally {
	rmSync(project, { recursive: true, force: true });
}
