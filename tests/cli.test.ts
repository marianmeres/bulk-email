import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { StatusLine, StatusLineOptions } from "@marianmeres/cli-status-line";
import {
	createMockTransport,
	type EmailTransport,
	type MockEmailTransport,
	type MockEmailTransportOptions,
	type NodemailerTransportOptions,
} from "@marianmeres/send-email";
import { type CliIo, runCli } from "../src/cli.ts";
import { makeCampaignDir, readLedgerFile } from "./_fixture.ts";

const SMTP_ENV =
	"SMTP_HOST=smtp.test\nSMTP_PORT=2525\nSMTP_FROM=Me <me@x.com>\nDELAY_MS=0\n";

interface Harness {
	io: CliIo;
	out: string[];
	err: string[];
	log: string[];
	sets: string[];
	stopped: string[];
	transports: MockEmailTransport[];
	smtpOptions: NodemailerTransportOptions[];
	confirms: string[];
	interrupt?: () => void;
	exits: number[];
}

function makeIo(
	overrides: Partial<CliIo> & { mock?: MockEmailTransportOptions } = {},
): Harness {
	const h: Harness = {
		out: [],
		err: [],
		log: [],
		sets: [],
		stopped: [],
		transports: [],
		smtpOptions: [],
		confirms: [],
		exits: [],
		io: {},
	};
	const fakeStatusLine = (_o: StatusLineOptions): StatusLine => ({
		set: (label, detail) => void h.sets.push(`${label} | ${detail ?? ""}`),
		inc: () => {},
		log: (...args) => void h.log.push(args.map(String).join(" ")),
		pause: () => {},
		resume: () => {},
		stop: (o) => void h.stopped.push(o?.text ?? ""),
		elapsedMs: 0,
	});
	const { mock, ...rest } = overrides;
	h.io = {
		out: (l) => void h.out.push(l),
		err: (l) => void h.err.push(l),
		env: () => undefined,
		isInteractive: () => false,
		confirm: (q) => {
			h.confirms.push(q);
			return true;
		},
		createTransport: (options): EmailTransport => {
			h.smtpOptions.push(options);
			const t = createMockTransport(mock);
			h.transports.push(t);
			return t;
		},
		statusLine: fakeStatusLine,
		onInterrupt: (handler) => {
			h.interrupt = handler;
			return () => {
				h.interrupt = undefined;
			};
		},
		exit: (code) => void h.exits.push(code),
		sleep: () => Promise.resolve(),
		...rest,
	};
	return h;
}

const allSent = (h: Harness) => h.transports.flatMap((t) => t.sentEmails);

// --- meta ------------------------------------------------------------------

test("cli: help / version / no command / unknown command", async () => {
	let h = makeIo();
	assert.deepStrictEqual(await runCli([], h.io), 0);
	assert.ok(h.out.join("\n").includes("Usage:"));
	h = makeIo();
	assert.deepStrictEqual(await runCli(["--help"], h.io), 0);
	assert.ok(h.out.join("\n").includes("send <dir>"));
	h = makeIo();
	assert.deepStrictEqual(await runCli(["version"], h.io), 0);
	assert.deepStrictEqual(/^\d+\.\d+\.\d+/.test(h.out[0]), true);
	h = makeIo();
	assert.deepStrictEqual(await runCli(["--dry-run"], h.io), 2);
	assert.ok(h.err[0].includes("a command is required"));
	h = makeIo();
	assert.deepStrictEqual(await runCli(["frobnicate", "x"], h.io), 2);
	assert.ok(h.err[0].includes("unknown command"));
});

test("cli: missing / nonexistent campaign dir → exit 2", async () => {
	let h = makeIo();
	assert.deepStrictEqual(await runCli(["status"], h.io), 2);
	assert.ok(h.err[0].includes("campaign directory is required"));
	h = makeIo();
	assert.deepStrictEqual(await runCli(["status", "/nope/nada"], h.io), 2);
	assert.ok(h.err[0].includes("not found"));
});

// --- status ----------------------------------------------------------------

test("cli status: text and json", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		recipients:
			"EMAIL,NAME\na@x.com,Alice\nb@x.com,\nA@X.COM,dup\nc@x.com,Carol\nd@x.com,Dan\n",
		ledger: [
			'{"ts":"2026-09-09T10:00:00.000Z","email":"a@x.com","status":"sent","attempt":1,"subject":"Hello Alice","id":"<1>"}',
			'{"ts":"2026-09-09T10:01:00.000Z","email":"c@x.com","status":"error","attempt":1,"error":"timeout"}',
			'{"ts":"2026-09-09T10:02:00.000Z","email":"d@x.com","status":"sending","attempt":1}',
			"",
		].join("\n"),
	});
	try {
		const h = makeIo();
		assert.deepStrictEqual(await runCli(["status", dir], h.io), 0);
		const text = h.out.join("\n");
		assert.ok(
			text.includes("Recipients: 4 — 1 sent, 1 retry, 1 data-error, 1 unknown"),
		);
		assert.ok(text.includes("Skipped CSV rows: row 3 duplicate of A@X.COM"));
		assert.ok(text.includes("✓ sent       a@x.com  2026-09-09 10:00  Hello Alice"));
		assert.ok(text.includes("! data-error b@x.com  empty: NAME"));
		assert.ok(text.includes("↻ retry      c@x.com  1× error: timeout"));
		assert.ok(
			text.includes("? unknown    d@x.com  interrupted mid-send 2026-09-09 10:02"),
		);

		const j = makeIo();
		assert.deepStrictEqual(await runCli(["status", dir, "--json"], j.io), 0);
		const parsed = JSON.parse(j.out[0]);
		assert.deepStrictEqual(parsed.ok, true);
		assert.deepStrictEqual(parsed.counts.sent, 1);
		assert.deepStrictEqual(parsed.items[0], {
			email: "a@x.com",
			address: "a@x.com",
			row: 1,
			status: "sent",
			attempts: 0,
			sentAt: "2026-09-09T10:00:00.000Z",
			id: "<1>",
		});
		assert.deepStrictEqual(parsed.items[2].lastError, "timeout");
		assert.deepStrictEqual(parsed.items[3].interruptedAt, "2026-09-09T10:02:00.000Z");
	} finally {
		await cleanup();
	}
});

test("cli status: corrupt ledger / missing template column → exit 2", async () => {
	const bad = await makeCampaignDir({ ledger: "garbage\n" });
	const col = await makeCampaignDir({ subject: "Hi ${TITLE}" });
	try {
		let h = makeIo();
		assert.deepStrictEqual(await runCli(["status", bad.dir], h.io), 2);
		assert.ok(h.err[0].includes("log.jsonl line 1"));
		h = makeIo();
		assert.deepStrictEqual(await runCli(["status", col.dir], h.io), 2);
		assert.ok(h.err[0].includes("TITLE"));
	} finally {
		await bad.cleanup();
		await col.cleanup();
	}
});

// --- preview ---------------------------------------------------------------

test("cli preview: first row by default, --to, json, placeholder sender", async () => {
	const { dir, cleanup } = await makeCampaignDir({ html: "<b>${NAME}</b>" });
	try {
		let h = makeIo();
		assert.deepStrictEqual(await runCli(["preview", dir], h.io), 0);
		let text = h.out.join("\n");
		assert.ok(text.includes("To:       a@x.com"));
		assert.ok(text.includes("From:     <SMTP_FROM not set>"));
		assert.ok(text.includes("Subject:  Hello Alice"));
		assert.ok(text.includes("Status:   pending"));
		assert.ok(text.includes("Dear Alice,"));
		assert.ok(text.includes("--- html (12 chars) ---\n<b>Alice</b>"));
		// Preventing threading is the default.
		assert.ok(
			text.includes(
				"Headers:  unique References + X-Entity-Ref-ID per send (no Gmail threading)",
			),
		);

		await writeFile(
			join(dir, ".env"),
			"SMTP_FROM=Me <me@x.com>\nSMTP_REPLY_TO=r@x.com\nBCC=me@x.com\nPREVENT_THREADING=true\n",
		);
		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["preview", dir, "--to", "B@x.com"], h.io),
			0,
		);
		text = h.out.join("\n");
		assert.ok(text.includes("To:       b@x.com"));
		assert.ok(text.includes("From:     Me <me@x.com>"));
		assert.ok(text.includes("Reply-To: r@x.com"));
		assert.ok(text.includes("Bcc:      me@x.com"));
		assert.ok(
			text.includes(
				"Headers:  unique References + X-Entity-Ref-ID per send (no Gmail threading)",
			),
		);

		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["preview", dir, "--to", "c@x.com", "--json"], h.io),
			0,
		);
		const j = JSON.parse(h.out[0]);
		assert.deepStrictEqual(j.message.subject, "Hello Carol");
		assert.deepStrictEqual(j.status, "pending");
		assert.deepStrictEqual(j.preventThreading, true);

		// ... and PREVENT_THREADING=false says so, in both output shapes.
		await writeFile(
			join(dir, ".env"),
			"SMTP_FROM=Me <me@x.com>\nPREVENT_THREADING=false\n",
		);
		h = makeIo();
		assert.deepStrictEqual(await runCli(["preview", dir], h.io), 0);
		assert.ok(
			h.out
				.join("\n")
				.includes(
					"Headers:  none added (PREVENT_THREADING=false — Gmail may thread sends)",
				),
		);
		h = makeIo();
		assert.deepStrictEqual(await runCli(["preview", dir, "--json"], h.io), 0);
		assert.deepStrictEqual(JSON.parse(h.out[0]).preventThreading, false);

		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["preview", dir, "--to", "zz@x.com"], h.io),
			2,
		);
		assert.ok(h.err[0].includes("zz@x.com"));
	} finally {
		await cleanup();
	}
});

// --- verify ----------------------------------------------------------------

test("cli verify: ok / missing SMTP_HOST / verify failure", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	const bare = await makeCampaignDir();
	try {
		let h = makeIo();
		assert.deepStrictEqual(await runCli(["verify", dir], h.io), 0);
		assert.ok(h.out[0].includes("connection + auth OK (smtp.test:2525)"));
		assert.deepStrictEqual(h.smtpOptions[0], { host: "smtp.test", port: 2525 });

		h = makeIo();
		assert.deepStrictEqual(await runCli(["verify", bare.dir], h.io), 2);
		assert.ok(h.err[0].includes("SMTP_HOST"));

		h = makeIo({ mock: { failOnVerify: true, errorMessage: "535 nope" } });
		assert.deepStrictEqual(await runCli(["verify", dir, "--json"], h.io), 1);
		assert.deepStrictEqual(JSON.parse(h.err[0]), { ok: false, error: "535 nope" });
	} finally {
		await cleanup();
		await bare.cleanup();
	}
});

// --- send ------------------------------------------------------------------

test("cli send --dry-run: renders through the mock, writes nothing, needs no SMTP config", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: "SMTP_FROM=me@x.com\n" });
	try {
		const h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "--dry-run"], h.io), 0);
		assert.deepStrictEqual(h.transports, []); // mock created internally, never via createTransport
		assert.deepStrictEqual(await readLedgerFile(dir), "");
		assert.deepStrictEqual(
			h.log.filter((l) => l.startsWith("[dry-run] ✓")).length,
			3,
		);
		assert.ok(h.log[0].includes("[dry-run] ✓ 1/3 a@x.com  Hello Alice"));
		assert.deepStrictEqual(h.stopped, ["[dry-run] done: 3 sent, 0 failed"]);
		assert.deepStrictEqual(h.confirms, []); // dry run never prompts
	} finally {
		await cleanup();
	}
});

test("cli send: -y sends, writes the ledger; a second run is a no-op (idempotent)", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		const h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 0);
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["a@x.com", "b@x.com", "c@x.com"],
		);
		assert.deepStrictEqual(allSent(h)[0].from, "Me <me@x.com>");
		assert.deepStrictEqual(h.transports[0].verifyCount, 1);
		assert.ok(
			h.out
				.join("\n")
				.includes('Sending 3 emails as "Me <me@x.com>" via smtp.test:2525'),
		);
		assert.deepStrictEqual(h.stopped, ["done: 3 sent, 0 failed"]);
		const ledger = (await readLedgerFile(dir))
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		assert.deepStrictEqual(
			ledger.map((e) => [e.email, e.status]),
			[
				["a@x.com", "sending"],
				["a@x.com", "sent"],
				["b@x.com", "sending"],
				["b@x.com", "sent"],
				["c@x.com", "sending"],
				["c@x.com", "sent"],
			],
		);

		const again = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], again.io), 0);
		assert.deepStrictEqual(again.transports, []); // no transport even created
		assert.ok(again.out.join("\n").includes("Recipients: 3 — 3 sent"));
		assert.deepStrictEqual(again.out.at(-1), "Nothing to send.");
		assert.deepStrictEqual((await readLedgerFile(dir)).trim().split("\n").length, 6);
	} finally {
		await cleanup();
	}
});

test("cli send: confirmation — non-tty without -y refuses; interactive 'no' aborts cleanly", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		let h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir], h.io), 2);
		assert.ok(h.err[0].includes("--yes"));
		assert.deepStrictEqual(await readLedgerFile(dir), "");

		h = makeIo({ isInteractive: () => true, confirm: () => false });
		assert.deepStrictEqual(await runCli(["send", dir], h.io), 0);
		assert.deepStrictEqual(h.out.at(-1), "Aborted, nothing sent.");
		assert.deepStrictEqual(h.transports, []);

		h = makeIo({ isInteractive: () => true });
		assert.deepStrictEqual(await runCli(["send", dir], h.io), 0);
		assert.deepStrictEqual(h.confirms, [
			'Send 3 emails as "Me <me@x.com>" via smtp.test:2525?',
		]);
		assert.deepStrictEqual(allSent(h).length, 3);
	} finally {
		await cleanup();
	}
});

test("cli send: failures → exit 1, retried on re-run, gave up after MAX_ATTEMPTS", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		env: SMTP_ENV + "MAX_ATTEMPTS=2\n",
		recipients: "EMAIL,NAME\na@x.com,Alice\n",
	});
	try {
		let h = makeIo({ mock: { failOnSend: true, errorMessage: "451 busy" } });
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 1);
		assert.ok(h.log.join("\n").includes("✗ 1/1 a@x.com  attempt 1: 451 busy"));
		assert.deepStrictEqual(h.stopped, ["done: 0 sent, 1 failed"]);

		h = makeIo({ mock: { failOnSend: true, errorMessage: "451 busy" } });
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 1);
		assert.ok(h.out.join("\n").includes("1 retry"));
		assert.ok(h.log.join("\n").includes("attempt 2 (gave up): 451 busy"));

		h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 0);
		assert.ok(h.out.join("\n").includes("1 gave-up"));
		assert.deepStrictEqual(h.out.at(-1), "Nothing to send.");

		const s = makeIo();
		await runCli(["status", dir], s.io);
		assert.ok(s.out.join("\n").includes("✗ gave-up    a@x.com  2× error: 451 busy"));

		// --max-attempts on the CLI raises the bar → retry again.
		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--max-attempts", "3"], h.io),
			0,
		);
		assert.deepStrictEqual(allSent(h).length, 1);
	} finally {
		await cleanup();
	}
});

test("cli send: --limit then continue; --only; --only already sent is explained", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		let h = makeIo();
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--limit", "1"], h.io),
			0,
		);
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["a@x.com"],
		);

		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--only", "c@x.com,a@x.com"], h.io),
			0,
		);
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["c@x.com"],
		);
		assert.ok(h.out.join("\n").includes("✓ a@x.com: sent — skipped"));

		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--only", "nobody@x.com"], h.io),
			2,
		);
		assert.ok(h.err[0].includes("nobody@x.com"));

		h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 0);
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["b@x.com"],
		);

		h = makeIo();
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--limit", "x"], h.io),
			2,
		);
		assert.ok(h.err[0].includes("--limit"));
	} finally {
		await cleanup();
	}
});

test("cli send: config problems fail before the prompt and before any transport", async () => {
	const noFrom = await makeCampaignDir({ env: "SMTP_HOST=smtp.test\n" });
	const noHost = await makeCampaignDir({ env: "SMTP_FROM=me@x.com\n" });
	const blank = await makeCampaignDir({
		env: SMTP_ENV,
		recipients: "EMAIL,NAME\na@x.com,\nb@x.com,Bob\n",
	});
	const badBool = await makeCampaignDir({
		env: SMTP_ENV + "PREVENT_THREADING=maybe\n",
	});
	try {
		let h = makeIo({ isInteractive: () => true });
		assert.deepStrictEqual(await runCli(["send", noFrom.dir], h.io), 2);
		assert.ok(h.err[0].includes("SMTP_FROM"));
		assert.deepStrictEqual(h.confirms, []);

		h = makeIo({ isInteractive: () => true });
		assert.deepStrictEqual(await runCli(["send", noHost.dir], h.io), 2);
		assert.ok(h.err[0].includes("SMTP_HOST"));
		assert.deepStrictEqual(h.confirms, []);

		h = makeIo({ isInteractive: () => true });
		assert.deepStrictEqual(await runCli(["send", badBool.dir], h.io), 2);
		assert.ok(h.err[0].includes("PREVENT_THREADING"));
		assert.deepStrictEqual(h.confirms, []);

		// data-error rows are reported and excluded; the rest goes out.
		h = makeIo();
		assert.deepStrictEqual(await runCli(["send", blank.dir, "-y"], h.io), 0);
		assert.ok(h.out.join("\n").includes("1 pending, 1 data-error"));
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["b@x.com"],
		);
	} finally {
		await noFrom.cleanup();
		await noHost.cleanup();
		await blank.cleanup();
		await badBool.cleanup();
	}
});

test("cli send: SMTP verify failure → exit 1, nothing sent, ledger untouched", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		const h = makeIo({
			mock: { failOnVerify: true, errorMessage: "535 bad credentials" },
		});
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 1);
		assert.ok(h.err[0].includes("535 bad credentials"));
		assert.deepStrictEqual(await readLedgerFile(dir), "");
		assert.deepStrictEqual(h.stopped.length, 1); // status line was stopped on the error path

		const nv = makeIo({ mock: { failOnVerify: true } });
		assert.deepStrictEqual(
			await runCli(["send", dir, "-y", "--no-verify"], nv.io),
			0,
		);
		assert.deepStrictEqual(allSent(nv).length, 3);
	} finally {
		await cleanup();
	}
});

test("cli send --json: single summary object, no transcript", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		const h = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y", "--json"], h.io), 0);
		assert.deepStrictEqual(h.log, []);
		assert.deepStrictEqual(h.out.length, 1);
		const j = JSON.parse(h.out[0]);
		assert.deepStrictEqual(j.ok, true);
		assert.deepStrictEqual(j.sent, 3);
		assert.deepStrictEqual(j.results.length, 3);
		assert.deepStrictEqual(j.results[0].email, "a@x.com");
		assert.deepStrictEqual(j.results[0].status, "sent");

		const again = makeIo();
		assert.deepStrictEqual(await runCli(["send", dir, "-y", "--json"], again.io), 0);
		assert.deepStrictEqual(JSON.parse(again.out[0]).total, 0);
	} finally {
		await cleanup();
	}
});

test("cli send: Ctrl-C once stops after the in-flight send; twice exits 130", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: SMTP_ENV });
	try {
		const h = makeIo();
		// Interrupt from inside the first send, i.e. while it is in flight.
		h.io.createTransport = (): EmailTransport => {
			const t = createMockTransport();
			h.transports.push(t);
			const real = t.send.bind(t);
			t.send = async (m) => {
				const r = await real(m);
				h.interrupt?.();
				return r;
			};
			return t;
		};
		assert.deepStrictEqual(await runCli(["send", dir, "-y"], h.io), 0);
		assert.deepStrictEqual(
			allSent(h).map((m) => m.to),
			["a@x.com"],
		);
		assert.ok(h.log.join("\n").includes("Ctrl-C: finishing the current send"));
		assert.ok(h.log.join("\n").includes("interrupted — stopped before 2/3"));
		assert.deepStrictEqual(h.stopped, [
			"done: 1 sent, 0 failed, interrupted (2 not attempted)",
		]);
		assert.deepStrictEqual(h.interrupt, undefined); // handler unsubscribed
		const ledger = (await readLedgerFile(dir)).trim().split("\n");
		assert.deepStrictEqual(ledger.length, 2); // sending + sent for a@x.com only

		const h2 = makeIo();
		h2.io.createTransport = (): EmailTransport => {
			const t = createMockTransport();
			h2.transports.push(t);
			const real = t.send.bind(t);
			t.send = async (m) => {
				const r = await real(m);
				h2.interrupt?.();
				h2.interrupt?.(); // second press → hard exit requested
				return r;
			};
			return t;
		};
		await runCli(["send", dir, "-y"], h2.io);
		assert.deepStrictEqual(h2.exits, [130]);
	} finally {
		await cleanup();
	}
});

test("cli send: --env-file replaces <dir>/.env; process env wins", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		env: "SMTP_HOST=dir.host\nSMTP_FROM=dir@x.com\n",
	});
	try {
		const shared = join(dir, "..", `bulk-email-shared-${crypto.randomUUID()}.env`);
		await writeFile(
			shared,
			"SMTP_HOST=shared.host\nSMTP_FROM=shared@x.com\nDELAY_MS=0\n",
		);
		try {
			const h = makeIo({
				env: (k) => (k === "SMTP_FROM" ? "proc@x.com" : undefined),
			});
			assert.deepStrictEqual(
				await runCli(["send", dir, "-y", "--env-file", shared], h.io),
				0,
			);
			assert.deepStrictEqual(h.smtpOptions[0].host, "shared.host");
			assert.deepStrictEqual(allSent(h)[0].from, "proc@x.com");
		} finally {
			await rm(shared);
		}
	} finally {
		await cleanup();
	}
});
