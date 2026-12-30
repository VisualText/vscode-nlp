// Converting analyzers to dot notation, from finding them to writing them: check
// every analyzer, say what was found, back up, write. Shared by the "Convert to Dot
// Notation" command and the nlpplus-convert-variables command line, so both do the
// same and say the same. No 'vscode' import.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ConversionPlan, findSpecFolders, planConversion, writeConversion } from "./convertFiles";
import { Engine, OldPin } from "./engineCheck";
import { verifyConversion } from "./verifyConversion";

export interface Analyzer {
	root: string;     // the folder that was asked for
	name: string;     // for people
	spec: string;
	plan?: ConversionPlan;
	problem?: string; // why it is left alone
	notes: string[];  // what was not checked
}

export const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The analyzers at or under some folders, with what would change in each.
export function findAnalyzers(roots: string[]): Analyzer[] {
	const found = new Map<string, Analyzer>();
	for (const root of roots.map((r) => path.resolve(r)))
		for (const spec of findSpecFolders(root)) {
			if (found.has(spec)) continue;
			const dir = /^spec$/i.test(path.basename(spec)) ? path.dirname(spec) : spec;
			const inside = path.relative(root, dir);
			const a: Analyzer = { root, spec, name: !inside || inside.startsWith("..") ? path.basename(dir) : inside, notes: [] };
			try {
				a.plan = planConversion(spec);
			} catch (e) {
				a.problem = `it could not be read (${errorText(e)})`;
			}
			found.set(spec, a);
		}
	return [...found.values()];
}

export const hasWork = (a: Analyzer) => !!a.plan?.changes.length;

// Check them on copies, a few at a time, and note the problem of each that fails.
// Throws when `signal` stops it.
export async function checkAnalyzers(engine: Engine, analyzers: Analyzer[], signal: AbortSignal, progress: (done: number) => void): Promise<void> {
	const waiting = analyzers.filter((a) => hasWork(a) && !a.problem);
	let done = 0;
	const worker = async () => {
		for (let a = waiting.shift(); a; a = waiting.shift()) {
			try {
				const verdict = await verifyConversion(engine, a.spec, a.plan!, signal);
				if (!verdict.same) a.problem = verdict.summary;
				a.notes = verdict.notes;
			} catch (e) {
				if (signal.aborted) throw e;
				a.problem = `it could not be checked (${errorText(e)})`;
			}
			progress(++done);
		}
	};
	const workers = Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
	let stopped: { reason: unknown } | undefined;
	await Promise.all(Array.from({ length: workers }, () => worker().catch((reason) => { stopped = { reason }; })));
	if (stopped) throw stopped.reason; // only now, when every copy has been removed
}

export const isReady = (a: Analyzer) => hasWork(a) && !a.problem;

// What was found, in lines for people.
export function report(analyzers: Analyzer[], checked: boolean): string[] {
	const ready = analyzers.filter(isReady), alone = analyzers.filter((a) => a.problem);
	const lines: string[] = [];
	if (ready.length)
		lines.push(`${ready.length} ${ready.length === 1 ? "is" : "are"} ready to convert.`
			+ (checked ? ` ${ready.length === 1 ? "It gives" : "They give"} the same results as before.` : " Not checked."));
	const none = analyzers.length - ready.length - alone.length;
	if (none) lines.push(`${none} ${none === 1 ? "has" : "have"} nothing to convert.`);
	if (alone.length) {
		lines.push(`${alone.length} will be left alone:`);
		for (const a of alone) lines.push(`  ${a.name}: ${a.problem}`);
	}
	for (const a of ready) for (const n of a.notes) lines.push(`Note for ${a.name}: ${n}`);
	return lines;
}

// Variables like S("x",1) that have no dot notation. They keep working.
export function staysAsIs(analyzers: Analyzer[]): string[] {
	return analyzers.filter((a) => !a.problem).flatMap((a) => (a.plan?.skipped || []).map((s) => `${a.name}: ${s}`));
}

export function pinLines(pins: OldPin[], from: string): string[] {
	return pins.map((p) => `${path.relative(from, p.file) || p.file}, line ${p.line}: ${p.text}  (needs ${p.needs} or later)`);
}

export interface Written {
	converted: Analyzer[];
	failed: Analyzer[];
	backups: string[]; // copying a backup over its folder undoes the conversion
}

// Write the analyzers that are ready. The original of every file that changes is
// first copied to the home folder, out of the way of the project and its git.
export function convertAnalyzers(analyzers: Analyzer[], now = new Date()): Written {
	const ready = analyzers.filter(isReady);
	const two = (n: number) => String(n).padStart(2, "0");
	const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
	const backups = new Map<string, string>();
	const home = path.join(os.homedir(), "nlpplus-backups");
	for (const a of ready) {
		let backup = backups.get(a.root);
		if (!backup) {
			fs.mkdirSync(home, { recursive: true });
			const base = path.join(home, `${path.basename(a.root) || "analyzers"}-${stamp}`);
			backup = base;
			for (let i = 2; fs.existsSync(backup); i++) backup = `${base}-${i}`;
			fs.mkdirSync(backup);
			backups.set(a.root, backup);
		}
		for (const c of a.plan!.changes) {
			const copy = path.join(backup, path.relative(a.root, c.file));
			fs.mkdirSync(path.dirname(copy), { recursive: true });
			fs.writeFileSync(copy, c.before, "latin1");
		}
	}
	const result: Written = { converted: [], failed: [], backups: [...backups.values()] };
	for (const a of ready) {
		try {
			writeConversion(a.plan!);
			result.converted.push(a);
		} catch (e) {
			a.problem = errorText(e);
			result.failed.push(a);
		}
	}
	return result;
}
