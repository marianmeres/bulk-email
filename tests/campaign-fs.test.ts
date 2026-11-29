import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
	assertCampaignDir,
	CAMPAIGN_FILES,
	createLedgerAppender,
	loadCampaign,
	loadCampaignEnv,
	loadLedger,
} from "../src/campaign-fs.ts";
import { ConfigError } from "../src/types.ts";
import { makeCampaignDir, readLedgerFile } from "./_fixture.ts";

test("assertCampaignDir: missing / not a directory → ConfigError", async () => {
	await assert.rejects(
		() => assertCampaignDir("/definitely/not/here"),
		(e: unknown) => e instanceof ConfigError && e.message.includes("not found"),
	);
	const { dir, cleanup } = await makeCampaignDir();
	try {
		await assert.rejects(
			() => assertCampaignDir(join(dir, CAMPAIGN_FILES.subject)),
			(e: unknown) =>
				e instanceof ConfigError && e.message.includes("not a directory"),
		);
		assert.deepStrictEqual(await assertCampaignDir(dir), dir);
	} finally {
		await cleanup();
	}
});

test("loadCampaign: reads templates + recipients; html optional; subject trimmed", async () => {
	const { dir, cleanup } = await makeCampaignDir({ subject: "  Hi ${NAME} \n" });
	try {
		const c = await loadCampaign(dir);
		assert.deepStrictEqual(c.templates.subject, "Hi ${NAME}");
		assert.deepStrictEqual(c.templates.html, undefined);
		assert.deepStrictEqual(c.recipients.length, 3);
		assert.deepStrictEqual(c.columns, ["EMAIL", "NAME"]);
		await writeFile(join(dir, CAMPAIGN_FILES.html), "<p>${NAME}</p>");
		assert.deepStrictEqual(
			(await loadCampaign(dir)).templates.html,
			"<p>${NAME}</p>",
		);
	} finally {
		await cleanup();
	}
});

test("loadCampaign: missing / blank required files → ConfigError", async () => {
	const { dir, cleanup } = await makeCampaignDir({ body: "   \n" });
	try {
		await assert.rejects(
			() => loadCampaign(dir),
			(e: unknown) =>
				e instanceof ConfigError && e.message.includes("body.txt is empty"),
		);
		await rm(join(dir, CAMPAIGN_FILES.recipients));
		await assert.rejects(
			() => loadCampaign(dir),
			(e: unknown) =>
				e instanceof ConfigError && e.message.includes("missing recipients.csv"),
		);
	} finally {
		await cleanup();
	}
});

test("loadLedger + createLedgerAppender: absent → empty; appends round-trip", async () => {
	const { dir, cleanup } = await makeCampaignDir();
	try {
		assert.deepStrictEqual((await loadLedger(dir)).entries, []);
		const append = createLedgerAppender(dir);
		await append({ ts: "t1", email: "a@x.com", status: "sending", attempt: 1 });
		await append({
			ts: "t2",
			email: "a@x.com",
			status: "sent",
			attempt: 1,
			id: "<1>",
		});
		const text = await readLedgerFile(dir);
		assert.deepStrictEqual(text.split("\n").length, 3); // two lines + trailing newline
		const state = await loadLedger(dir);
		assert.deepStrictEqual(state.entries.length, 2);
		assert.deepStrictEqual(state.records.get("a@x.com")?.sent?.id, "<1>");
	} finally {
		await cleanup();
	}
});

test("loadLedger: corrupt ledger → ConfigError", async () => {
	const { dir, cleanup } = await makeCampaignDir({ ledger: "{oops\n" });
	try {
		await assert.rejects(
			() => loadLedger(dir),
			(e: unknown) => e instanceof ConfigError && e.message.includes("line 1"),
		);
	} finally {
		await cleanup();
	}
});

test("loadCampaignEnv: <dir>/.env optional; process env wins unless blank", async () => {
	const { dir, cleanup } = await makeCampaignDir({
		env: "SMTP_HOST=file.host\nSMTP_FROM=file@x.com\nDELAY_MS=5\n",
	});
	try {
		const env = await loadCampaignEnv(dir, {
			processEnv: (k) =>
				(({ SMTP_HOST: "proc.host", SMTP_FROM: "  " }) as Record<string, string>)[
					k
				],
		});
		assert.deepStrictEqual(env("SMTP_HOST"), "proc.host");
		assert.deepStrictEqual(env("SMTP_FROM"), "file@x.com");
		assert.deepStrictEqual(env("DELAY_MS"), "5");
		assert.deepStrictEqual(env("NOPE"), undefined);
	} finally {
		await cleanup();
	}
});

test("loadCampaignEnv: no .env at all is fine; explicit --env-file must exist and replaces <dir>/.env", async () => {
	const { dir, cleanup } = await makeCampaignDir({ env: "SMTP_HOST=dir.host\n" });
	const { dir: bare, cleanup: cleanupBare } = await makeCampaignDir();
	try {
		const none = await loadCampaignEnv(bare, { processEnv: () => undefined });
		assert.deepStrictEqual(none("SMTP_HOST"), undefined);

		await assert.rejects(
			() =>
				loadCampaignEnv(dir, {
					envFile: join(dir, "missing.env"),
					processEnv: () => undefined,
				}),
			(e: unknown) =>
				e instanceof ConfigError && e.message.includes("env file not found"),
		);

		const shared = join(bare, "shared.env");
		await writeFile(shared, "SMTP_HOST=shared.host\n");
		const env = await loadCampaignEnv(dir, {
			envFile: shared,
			processEnv: () => undefined,
		});
		assert.deepStrictEqual(env("SMTP_HOST"), "shared.host"); // not dir.host
	} finally {
		await cleanup();
		await cleanupBare();
	}
});
