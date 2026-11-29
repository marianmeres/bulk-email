import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlausibleEmail, normalizeEmail, parseRecipients } from "../src/recipients.ts";
import { ConfigError } from "../src/types.ts";

test("normalizeEmail: trims and lower-cases", () => {
	assert.deepStrictEqual(
		normalizeEmail("  Foo.Bar@Example.COM "),
		"foo.bar@example.com",
	);
});

test("isPlausibleEmail: loose but not silly", () => {
	for (const ok of ["a@b.co", "first.last+tag@sub.example.org", "ÁČ@example.org"]) {
		assert.deepStrictEqual(isPlausibleEmail(ok), true, ok);
	}
	for (const bad of [
		"",
		"   ",
		"nope",
		"@x.com",
		"a@",
		"a@b",
		"a b@c.com",
		"a@@b.com",
		"a@.com",
		"a@b.",
	]) {
		assert.deepStrictEqual(isPlausibleEmail(bad), false, bad);
	}
});

test("parseRecipients: header → context, EMAIL case-insensitive, values trimmed", () => {
	const r = parseRecipients("email, NAME ,City\n A@B.com , Müller , Zürich\n");
	assert.deepStrictEqual(r.columns, ["email", "NAME", "City"]);
	assert.deepStrictEqual(r.recipients.length, 1);
	assert.deepStrictEqual(r.recipients[0], {
		email: "a@b.com",
		address: "A@B.com",
		row: 1,
		context: { email: "A@B.com", NAME: "Müller", City: "Zürich" },
	});
	assert.deepStrictEqual(r.skipped, []);
});

test("parseRecipients: BOM, CRLF, quoted fields with commas/newlines", () => {
	const r = parseRecipients(
		'﻿EMAIL,NOTE\r\na@b.com,"hello, ""world""\r\nsecond line"\r\n',
	);
	assert.deepStrictEqual(r.recipients[0].context.NOTE, 'hello, "world"\r\nsecond line');
});

test("parseRecipients: duplicates (case-insensitive) → first wins, later skipped", () => {
	const r = parseRecipients("EMAIL,NAME\na@b.com,One\nA@B.COM,Two\nc@d.com,Three\n");
	assert.deepStrictEqual(
		r.recipients.map((x) => x.context.NAME),
		["One", "Three"],
	);
	assert.deepStrictEqual(r.skipped, [
		{
			row: 2,
			reason: "duplicate",
			email: "A@B.COM",
		},
	]);
});

test("parseRecipients: invalid addresses and blank rows are skipped and reported", () => {
	const r = parseRecipients(
		"EMAIL,NAME\n,NoMail\nnot-an-email,Bad\n,\n\n\nok@x.com,Fine\n",
	);
	assert.deepStrictEqual(
		r.recipients.map((x) => x.email),
		["ok@x.com"],
	);
	assert.deepStrictEqual(r.skipped, [
		{ row: 1, reason: "invalid-email", email: "" },
		{ row: 2, reason: "invalid-email", email: "not-an-email" },
		{ row: 3, reason: "empty-row" },
		{ row: 4, reason: "empty-row" },
		{ row: 5, reason: "empty-row" },
	]);
});

test("parseRecipients: ragged rows — missing cells become empty strings", () => {
	const r = parseRecipients("EMAIL,NAME,CITY\na@b.com,Only\n");
	assert.deepStrictEqual(r.recipients[0].context, {
		EMAIL: "a@b.com",
		NAME: "Only",
		CITY: "",
	});
});

test("parseRecipients: no EMAIL column → ConfigError", () => {
	assert.throws(
		() => parseRecipients("MAIL,NAME\na@b.com,x\n"),
		(e: unknown) => e instanceof ConfigError && e.message.includes("no EMAIL column"),
	);
});

test("parseRecipients: empty file → ConfigError", () => {
	assert.throws(
		() => parseRecipients(""),
		(e: unknown) => e instanceof ConfigError && e.message.includes("empty"),
	);
	assert.throws(
		() => parseRecipients("\n\n"),
		(e: unknown) => e instanceof ConfigError && e.message.includes("empty"),
	);
});

test("parseRecipients: duplicate header → ConfigError", () => {
	assert.throws(
		() => parseRecipients("EMAIL,NAME,NAME\n"),
		(e: unknown) =>
			e instanceof ConfigError && e.message.includes("duplicate column"),
	);
});

test("parseRecipients: header only → zero recipients, no error", () => {
	const r = parseRecipients("EMAIL,NAME\n");
	assert.deepStrictEqual(r.recipients, []);
	assert.deepStrictEqual(r.columns, ["EMAIL", "NAME"]);
});
