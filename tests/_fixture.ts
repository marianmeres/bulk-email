/** Shared test helper: builds a throwaway campaign directory. */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface FixtureFiles {
	subject?: string;
	body?: string;
	html?: string;
	recipients?: string;
	env?: string;
	ledger?: string;
}

export const DEFAULT_FILES: Required<Omit<FixtureFiles, "html" | "env" | "ledger">> = {
	subject: "Hello ${NAME}",
	body: "Dear ${NAME},\n\nthis is for ${EMAIL}.\n",
	recipients: "EMAIL,NAME\na@x.com,Alice\nb@x.com,Bob\nc@x.com,Carol\n",
};

/** Creates a temp campaign dir; returns its path and a cleanup function. */
export async function makeCampaignDir(
	files: FixtureFiles = {},
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
	const dir = await mkdtemp(join(tmpdir(), "bulk-email-test-"));
	const merged = { ...DEFAULT_FILES, ...files };
	await writeFile(join(dir, "subject.txt"), merged.subject);
	await writeFile(join(dir, "body.txt"), merged.body);
	await writeFile(join(dir, "recipients.csv"), merged.recipients);
	if (files.html !== undefined) {
		await writeFile(join(dir, "body.html"), files.html);
	}
	if (files.env !== undefined) await writeFile(join(dir, ".env"), files.env);
	if (files.ledger !== undefined) {
		await writeFile(join(dir, "log.jsonl"), files.ledger);
	}
	return { dir, cleanup: () => rm(dir, { recursive: true }) };
}

export async function readLedgerFile(dir: string): Promise<string> {
	try {
		return await readFile(join(dir, "log.jsonl"), "utf8");
	} catch (e) {
		if (e instanceof Error && "code" in e && e.code === "ENOENT") return "";
		throw e;
	}
}
