import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveCampaignSettings } from "../src/settings.ts";
import { ConfigError } from "../src/types.ts";

const envFrom = (rec: Record<string, string>) => (k: string) => rec[k];

test("resolveCampaignSettings: defaults", () => {
	assert.deepStrictEqual(resolveCampaignSettings(envFrom({})), {
		delayMs: 10_000,
		maxAttempts: 3,
		preventThreading: true,
	});
});

test("resolveCampaignSettings: env values, blanks treated as unset", () => {
	assert.deepStrictEqual(
		resolveCampaignSettings(
			envFrom({
				SMTP_FROM: " Me <me@x.com> ",
				SMTP_REPLY_TO: "",
				BCC: "copy@x.com",
				DELAY_MS: "0",
				MAX_ATTEMPTS: " 5 ",
			}),
		),
		{
			from: "Me <me@x.com>",
			bcc: "copy@x.com",
			delayMs: 0,
			maxAttempts: 5,
			preventThreading: true,
		},
	);
});

test("resolveCampaignSettings: overrides win over env; strings parsed", () => {
	assert.deepStrictEqual(
		resolveCampaignSettings(
			envFrom({ DELAY_MS: "1000", MAX_ATTEMPTS: "2", SMTP_FROM: "a@x.com" }),
			{
				delayMs: "250",
				maxAttempts: 4,
				from: "b@x.com",
			},
		),
		{ from: "b@x.com", delayMs: 250, maxAttempts: 4, preventThreading: true },
	);
});

test("resolveCampaignSettings: malformed → ConfigError", () => {
	assert.throws(
		() => resolveCampaignSettings(envFrom({ DELAY_MS: "1e3" })),
		(e: unknown) => e instanceof ConfigError && e.message.includes("DELAY_MS"),
	);
	assert.throws(
		() => resolveCampaignSettings(envFrom({ DELAY_MS: "-1" })),
		(e: unknown) => e instanceof ConfigError && e.message.includes("DELAY_MS"),
	);
	assert.throws(
		() => resolveCampaignSettings(envFrom({ MAX_ATTEMPTS: "0" })),
		(e: unknown) => e instanceof ConfigError && e.message.includes("MAX_ATTEMPTS"),
	);
	assert.throws(
		() => resolveCampaignSettings(envFrom({}), { maxAttempts: 0 }),
		(e: unknown) => e instanceof ConfigError && e.message.includes("--max-attempts"),
	);
	assert.throws(
		() => resolveCampaignSettings(envFrom({}), { delayMs: 1.5 }),
		(e: unknown) => e instanceof ConfigError && e.message.includes("--delay"),
	);
	assert.throws(
		() => resolveCampaignSettings(envFrom({ PREVENT_THREADING: "maybe" })),
		(e: unknown) =>
			e instanceof ConfigError && e.message.includes("PREVENT_THREADING"),
	);
});

test("resolveCampaignSettings: PREVENT_THREADING is boolean-ish, on by default", () => {
	const resolve = (value: string, override?: boolean | string) =>
		resolveCampaignSettings(
			envFrom({ PREVENT_THREADING: value }),
			override === undefined ? {} : { preventThreading: override },
		);
	for (const on of ["true", " TRUE ", "1", "yes", "on"]) {
		assert.deepStrictEqual(resolve(on).preventThreading, true, on);
	}
	for (const off of ["false", "0", "no", "off"]) {
		assert.deepStrictEqual(resolve(off).preventThreading, false, off);
	}
	// Blank/unset is not "off" — it falls through to the default, which is on.
	for (const blank of ["", " "]) {
		assert.deepStrictEqual(resolve(blank).preventThreading, true, blank);
	}
	// Overrides win in both directions; a blank override falls through to env.
	assert.deepStrictEqual(resolve("true", false).preventThreading, false);
	assert.deepStrictEqual(resolve("false", "yes").preventThreading, true);
	assert.deepStrictEqual(resolve("on", " ").preventThreading, true);
});
