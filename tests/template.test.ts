import assert from "node:assert/strict";
import { test } from "node:test";
import {
	assertStrictVariablesHaveColumns,
	extractCampaignVariables,
	extractTemplateVariables,
	findEmptyStrictVariables,
	renderEmail,
} from "../src/template.ts";
import { ConfigError, type Recipient } from "../src/types.ts";

const recipient = (context: Record<string, string>, row = 1): Recipient => ({
	email: (context.EMAIL ?? "x@y.com").toLowerCase(),
	address: context.EMAIL ?? "x@y.com",
	row,
	context,
});

test("extractTemplateVariables: braced, unbraced, fallbacks, assertions, escapes", () => {
	const vars = extractTemplateVariables(
		"Hi ${NAME}, $CITY, ${REGION:-Europe}, ${OPT-x}, ${FLAG:+yes}, ${ID:?required}, ${ID!}, $$100 $$NOT, ${lower}",
	);
	assert.deepStrictEqual(vars, [
		{ name: "NAME", strict: true },
		{ name: "CITY", strict: true },
		{ name: "REGION", strict: false },
		{ name: "OPT", strict: false },
		{ name: "FLAG", strict: false },
		{ name: "ID", strict: true },
		{ name: "lower", strict: true },
	]);
});

test("extractTemplateVariables: a name is strict if any reference is strict", () => {
	assert.deepStrictEqual(extractTemplateVariables("${A:-x} and ${A}"), [
		{
			name: "A",
			strict: true,
		},
	]);
	assert.deepStrictEqual(extractTemplateVariables("${A} and ${A:-x}"), [
		{
			name: "A",
			strict: true,
		},
	]);
});

test("extractTemplateVariables: exact column key wins over operator parsing", () => {
	assert.deepStrictEqual(extractTemplateVariables("${my-var}", ["my-var"]), [
		{
			name: "my-var",
			strict: true,
		},
	]);
	assert.deepStrictEqual(extractTemplateVariables("${my-var}"), [
		{
			name: "my",
			strict: false,
		},
	]);
});

test("extractTemplateVariables: lowercase unbraced is literal, unterminated brace ignored", () => {
	assert.deepStrictEqual(extractTemplateVariables("$name and ${OPEN"), []);
	assert.deepStrictEqual(extractTemplateVariables("price $5 and $ alone"), []);
});

test("extractCampaignVariables: merges subject/text/html", () => {
	assert.deepStrictEqual(
		extractCampaignVariables({ subject: "${A}", text: "${B:-x}", html: "${B} ${C}" }),
		[
			{ name: "A", strict: true },
			{ name: "B", strict: true },
			{
				name: "C",
				strict: true,
			},
		],
	);
});

test("assertStrictVariablesHaveColumns: passes / throws naming the missing ones", () => {
	assertStrictVariablesHaveColumns({ subject: "${A}", text: "${B:-x} ${C}" }, [
		"A",
		"C",
		"EMAIL",
	]);
	assert.throws(
		() =>
			assertStrictVariablesHaveColumns({ subject: "${A} ${D}", text: "${B:-x}" }, [
				"A",
				"EMAIL",
			]),
		(e: unknown) =>
			e instanceof ConfigError &&
			e.message.includes("D") &&
			e.message.includes("${D:-fallback}"),
	);
});

test("findEmptyStrictVariables: blank or missing strict values; fallbacks ignored", () => {
	const tpl = { subject: "${NAME}", text: "${CITY:-BA} ${TITLE}" };
	assert.deepStrictEqual(
		findEmptyStrictVariables(
			tpl,
			recipient({ EMAIL: "a@b.com", NAME: " ", CITY: "" }),
			["EMAIL", "NAME", "CITY", "TITLE"],
		),
		["NAME", "TITLE"],
	);
	assert.deepStrictEqual(
		findEmptyStrictVariables(
			tpl,
			recipient({ EMAIL: "a@b.com", NAME: "X", TITLE: "Dr." }),
			["EMAIL", "NAME", "CITY", "TITLE"],
		),
		[],
	);
});

test("renderEmail: interpolates, single-line subject, optional fields", () => {
	const r = renderEmail(
		{
			subject: "  Hello ${NAME}\n  again ",
			text: "Dear ${NAME},\n$$5 for ${CITY:-you}",
			html: "<b>${NAME}</b>",
		},
		recipient({ EMAIL: "A@B.com", NAME: "Müller" }),
		{
			from: "Me <me@x.com>",
			replyTo: "r@x.com",
			bcc: "me@x.com",
			delayMs: 0,
			maxAttempts: 1,
		},
	);
	assert.deepStrictEqual(r, {
		to: "A@B.com",
		from: "Me <me@x.com>",
		subject: "Hello Müller again",
		text: "Dear Müller,\n$5 for you",
		html: "<b>Müller</b>",
		replyTo: "r@x.com",
		bcc: "me@x.com",
	});
});

test("renderEmail: no html → no html key; no replyTo/bcc → absent", () => {
	const r = renderEmail({ subject: "s", text: "t" }, recipient({ EMAIL: "a@b.com" }), {
		from: "f@x.com",
		delayMs: 0,
		maxAttempts: 1,
	});
	assert.deepStrictEqual(Object.keys(r).sort(), ["from", "subject", "text", "to"]);
});

test("renderEmail: missing from → ConfigError", () => {
	assert.throws(
		() =>
			renderEmail({ subject: "s", text: "t" }, recipient({ EMAIL: "a@b.com" }), {
				delayMs: 0,
				maxAttempts: 1,
			}),
		(e: unknown) => e instanceof ConfigError && e.message.includes("SMTP_FROM"),
	);
});

test("renderEmail: interpolate assertion → ConfigError with row + email", () => {
	assert.throws(
		() =>
			renderEmail(
				{ subject: "s", text: "${X:?X is required}" },
				recipient({ EMAIL: "a@b.com" }, 7),
				{
					from: "f@x.com",
					delayMs: 0,
					maxAttempts: 1,
				},
			),
		(e: unknown) =>
			e instanceof ConfigError && e.message === "row 7 (a@b.com): X is required",
	);
});
