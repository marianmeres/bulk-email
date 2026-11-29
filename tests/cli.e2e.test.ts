// End-to-end: spawn the CLI and check its stream contract and exit codes, through
// what the unit tests inject away — argument parsing, `process.env`, `<dir>/.env`
// loading, the non-TTY confirmation refusal, SIGINT, the real nodemailer transport
// (against tests/_fake-smtp.ts on localhost), and that the process exits on its own
// when done.
//
// The CLI runs on Node from source (src/bin.ts, the npm bin). `CLI_RUNTIME=deno` runs
// src/main.ts on Deno instead (`pnpm run test:deno`): the JSR entry, as
// `deno run -A jsr:@marianmeres/bulk-email` executes it.

import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeSmtp } from "./_fake-smtp.ts";
import { makeCampaignDir, readLedgerFile } from "./_fixture.ts";

const path = (rel: string): string => fileURLToPath(new URL(rel, import.meta.url));

/** How the CLI is started: Node by default, Deno under `CLI_RUNTIME=deno`. */
const CLI_ARGV: [string, ...string[]] =
	process.env.CLI_RUNTIME === "deno"
		? [
				"deno",
				"run",
				"-A",
				"--no-lock",
				"--config",
				path("../jsr.json"),
				path("../src/main.ts"),
			]
		: [process.execPath, path("../src/bin.ts")];

/**
 * The caller's environment minus everything the CLI reads, so a developer's own
 * setup cannot leak in (process env wins over `<dir>/.env`).
 */
const CAMPAIGN_KEYS = /^(SMTP_|BCC$|DELAY_MS$|MAX_ATTEMPTS$|PREVENT_THREADING$)/;
const BASE_ENV: Record<string, string | undefined> = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !CAMPAIGN_KEYS.test(k)),
);

interface CliRun {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
}

/**
 * Runs the CLI to completion (async, so an in-process fake SMTP server can answer).
 * stdin is /dev/null: not a TTY. `onSpawn` gets the child (to signal it);
 * `onStdout` sees stdout as it arrives.
 */
function cli(
	args: string[],
	opts: {
		env?: Record<string, string>;
		onSpawn?: (child: ChildProcess) => void;
		onStdout?: (soFar: string, child: ChildProcess) => void;
	} = {},
): Promise<CliRun> {
	return new Promise((resolve, reject) => {
		const child = spawn(CLI_ARGV[0], [...CLI_ARGV.slice(1), ...args], {
			env: { ...BASE_ENV, ...opts.env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8").on("data", (c: string) => {
			stdout += c;
			opts.onStdout?.(stdout, child);
		});
		child.stderr.setEncoding("utf8").on("data", (c: string) => {
			stderr += c;
		});
		child.on("error", reject);
		child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
		opts.onSpawn?.(child);
	});
}

const ledgerLines = async (dir: string) =>
	(await readLedgerFile(dir))
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as { email: string; status: string });

test("--version prints the package version; help and usage errors", async () => {
	const pkg = JSON.parse(await readFile(path("../package.json"), "utf8"));
	assert.deepStrictEqual(await cli(["--version"]), {
		code: 0,
		signal: null,
		stdout: `${pkg.version}\n`,
		stderr: "",
	});

	const help = await cli(["--help"]);
	assert.equal(help.code, 0);
	assert.match(
		help.stdout,
		/Usage:\n {2}bulk-email <command> <campaign-dir> \[options\]/,
	);
	assert.match(help.stdout, /npx @marianmeres\/bulk-email/);
	assert.match(help.stdout, /deno run -A jsr:@marianmeres\/bulk-email/);

	const none = await cli(["--dry-run"]);
	assert.equal(none.code, 2);
	assert.match(none.stderr, /a command is required/);
});

test("strict flags: an unknown option or a missing value is a usage error (exit 2)", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: "SMTP_FROM=me@x.com\n" });
	try {
		const typo = await cli(["send", dir, "--dryrun"]);
		assert.equal(typo.code, 2);
		assert.match(typo.stderr, /Unknown option '--dryrun'/);
		assert.equal(await readLedgerFile(dir), "");

		const noValue = await cli(["send", dir, "--dry-run", "--limit"]);
		assert.equal(noValue.code, 2);
		assert.match(noValue.stderr, /--limit/);

		const json = await cli(["status", dir, "--json", "--bogus"]);
		assert.equal(json.code, 2);
		assert.equal(JSON.parse(json.stderr).ok, false);
	} finally {
		await cleanup();
	}
});

test("<dir>/.env is read (a leading BOM dropped); process env wins", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		env: "﻿SMTP_FROM=Your Name <you@example.com>\nSMTP_REPLY_TO=file@x.com\n",
	});
	try {
		const file = await cli(["preview", dir, "--json"]);
		assert.equal(file.code, 0, file.stderr);
		const m = JSON.parse(file.stdout).message;
		assert.equal(m.from, "Your Name <you@example.com>");
		assert.equal(m.replyTo, "file@x.com");

		const proc = await cli(["preview", dir, "--json"], {
			env: { SMTP_REPLY_TO: "proc@x.com" },
		});
		assert.equal(JSON.parse(proc.stdout).message.replyTo, "proc@x.com");
	} finally {
		await cleanup();
	}
});

test("send: without -y on a non-TTY refuses (exit 2); --dry-run --json writes nothing", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		env: "SMTP_HOST=127.0.0.1\nSMTP_PORT=1\nSMTP_FROM=me@x.com\n",
	});
	try {
		const refused = await cli(["send", dir]);
		assert.equal(refused.code, 2);
		assert.match(refused.stderr, /--yes/);

		const dry = await cli(["send", dir, "--dry-run", "--json"]);
		assert.equal(dry.code, 0, dry.stderr);
		const j = JSON.parse(dry.stdout);
		assert.equal(j.ok, true);
		assert.equal(j.dryRun, true);
		assert.equal(j.sent, 3);
		assert.equal(await readLedgerFile(dir), "");
	} finally {
		await cleanup();
	}
});

test("send -y through real SMTP: ledger written, the process exits on its own", async () => {
	const smtp = await startFakeSmtp();
	const { dir, cleanup } = await makeCampaignDir({
		env: `SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_FROM=me@x.com\nDELAY_MS=0\n`,
	});
	try {
		const r = await cli(["send", dir, "-y"]);
		assert.equal(r.code, 0, r.stderr);
		assert.match(r.stdout, /done: 3 sent, 0 failed/);
		assert.equal(smtp.messages.length, 3);
		assert.deepStrictEqual(
			(await ledgerLines(dir)).map((e) => e.status),
			["sending", "sent", "sending", "sent", "sending", "sent"],
		);

		const again = await cli(["send", dir, "-y"]);
		assert.equal(again.code, 0);
		assert.match(again.stdout, /Nothing to send\./);
		assert.equal(smtp.messages.length, 3);
	} finally {
		await cleanup();
		await smtp.close();
	}
});

test("SIGINT once: the in-flight send finishes, the delay is skipped, exit 0", async () => {
	const smtp = await startFakeSmtp();
	const { dir, cleanup } = await makeCampaignDir({
		// A long delay: the run would sit in it for a minute without the abort.
		env: `SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_FROM=me@x.com\nDELAY_MS=60000\n`,
	});
	try {
		const started = Date.now();
		let signalled = false;
		const r = await cli(["send", dir, "-y"], {
			onStdout: (soFar, child) => {
				if (!signalled && soFar.includes("✓ 1/3")) {
					signalled = true;
					child.kill("SIGINT");
				}
			},
		});
		assert.equal(r.code, 0, r.stderr);
		assert.ok(Date.now() - started < 30_000, "the delay was not cut short");
		assert.match(r.stdout, /interrupted — stopped before 2\/3/);
		assert.match(r.stdout, /done: 1 sent, 0 failed, interrupted \(2 not attempted\)/);
		assert.equal(smtp.messages.length, 1);
		assert.deepStrictEqual(
			(await ledgerLines(dir)).map((e) => [e.email, e.status]),
			[
				["a@x.com", "sending"],
				["a@x.com", "sent"],
			],
		);
	} finally {
		await cleanup();
		await smtp.close();
	}
});

test("SIGINT twice during an in-flight send: exit 130, the send left as 'sending'", async () => {
	const smtp = await startFakeSmtp();
	let release = () => {};
	let held = () => {};
	const isHeld = new Promise<void>((r) => {
		held = r;
	});
	smtp.holdData = () => {
		held();
		return new Promise<void>((r) => {
			release = r;
		});
	};
	const { dir, cleanup } = await makeCampaignDir({
		env: `SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_FROM=me@x.com\nDELAY_MS=0\n`,
	});
	try {
		let child: ChildProcess | undefined;
		const run = cli(["send", dir, "-y", "--no-verify"], {
			onSpawn: (c) => {
				child = c;
			},
		});
		// The first message's DATA is held: the send is in flight, its "sending" line
		// already in the ledger, the SIGINT handler registered.
		await isHeld;
		child?.kill("SIGINT");
		await new Promise((r) => setTimeout(r, 200));
		child?.kill("SIGINT");
		const r = await run;
		assert.equal(r.code, 130, r.stderr);
		release();
		assert.deepStrictEqual(
			(await ledgerLines(dir)).map((e) => [e.email, e.status]),
			[["a@x.com", "sending"]],
		);
	} finally {
		release();
		await cleanup();
		await smtp.close();
	}
});
