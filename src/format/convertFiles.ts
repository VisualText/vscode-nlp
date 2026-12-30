// Convert the pass files of an analyzer to dot notation, on disk.
//
// Shared by the "Convert Variables to Dot Notation" command and the
// nlpplus-convert-variables command line, so no 'vscode' import here. Planning
// and writing are separate steps: both callers show the plan before they write.

import * as fs from "fs";
import * as path from "path";
import { convertToDotVariables } from "./dotVariables";

const SEQUENCE_FILE = "analyzer.seq";

export interface FileChange {
	file: string;
	before: string; // latin1, which keeps every byte of a file in any encoding
	after: string;
}

export interface ConversionPlan {
	changes: FileChange[];
	converted: number;
	skipped: string[]; // "file:line: text", for variables left as they were
}

function entries(dir: string): fs.Dirent[] {
	return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
}

// Every pass file under a spec folder, including those not in the sequence.
// Links are not followed: they may lead out of the analyzer.
function passFiles(dir: string): string[] {
	const files: string[] = [];
	for (const e of entries(dir)) {
		const full = path.join(dir, e.name);
		if (e.isDirectory()) files.push(...passFiles(full));
		else if (e.isFile() && /\.(nlp|pat)$/i.test(e.name)) files.push(full);
	}
	return files;
}

// The spec folders at or under a folder: those with an analyzer.seq.
export function findSpecFolders(dir: string): string[] {
	const list = entries(dir);
	if (list.some((e) => e.isFile() && e.name.toLowerCase() === SEQUENCE_FILE)) return [dir];
	const found: string[] = [];
	for (const e of list)
		if (e.isDirectory() && e.name !== "node_modules" && e.name !== ".git")
			found.push(...findSpecFolders(path.join(dir, e.name)));
	return found;
}

export function planConversion(specDir: string): ConversionPlan {
	const plan: ConversionPlan = { changes: [], converted: 0, skipped: [] };
	for (const file of passFiles(specDir)) {
		const before = fs.readFileSync(file, "latin1");
		const result = convertToDotVariables(before);
		for (const skip of result.skipped)
			plan.skipped.push(`${path.relative(specDir, file)}:${before.slice(0, skip.start).split("\n").length}: ${skip.text}`);
		if (!result.converted) continue;
		plan.converted += result.converted;
		plan.changes.push({ file, before, after: result.text });
	}
	return plan;
}

// Write a plan, all of it or none: an analyzer whose files are half written is
// still valid, but nobody could tell which half. Throws when nothing was written.
export function writeConversion(plan: ConversionPlan): void {
	for (const c of plan.changes)
		if (fs.readFileSync(c.file, "latin1") !== c.before)
			throw new Error(`${path.basename(c.file)} changed in the meantime`);
	const written: FileChange[] = [];
	try {
		for (const c of plan.changes) {
			written.push(c);
			fs.writeFileSync(c.file, c.after, "latin1");
		}
	} catch (err) {
		for (const c of written) {
			try { fs.writeFileSync(c.file, c.before, "latin1"); } catch { /* the first error is the one to report */ }
		}
		throw err;
	}
}
