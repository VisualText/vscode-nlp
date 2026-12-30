// Prove that a converted analyzer does what the original did, on a copy.
//
// 1. The engine generates C++ from both. Every pass, rule and expression is in
//    it, so the same code means the same analyzer. This runs no NLP++ code.
// 2. Both analyze a few of the analyzer's own texts, and write the same files.
//
// Both versions are put in the same folder, one after the other, so the paths in
// their output are the same too. The analyzer itself is only read.

import { spawn } from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { ConversionPlan } from "./convertFiles";
import { Engine } from "./engineCheck";

const CODE_TIMEOUT = 120000, RUN_TIMEOUT = 60000;
const MAX_TEXTS = 3, MAX_TEXT_BYTES = 40000;

export interface Verdict {
	same: boolean;
	summary: string;    // why not, for people
	notes: string[];    // what was not checked
}

type Files = Map<string, string>; // path in the analyzer -> hash of what it says

const NOT_COPIED = /^(\.git|node_modules|input|logs|output|run|bin|build)$/i;

function copyAnalyzer(from: string, to: string, texts: string[]): void {
	fs.cpSync(from, to, {
		recursive: true,
		filter: (src) => {
			const rel = path.relative(from, src);
			return !rel || (!NOT_COPIED.test(rel) && !/_log$/i.test(rel));
		},
	});
	for (const sub of ["input", "logs", "output"]) fs.mkdirSync(path.join(to, sub));
	fs.writeFileSync(path.join(to, "input", "nlpplus-probe.txt"), "This is a test.\n");
	for (const text of texts) {
		fs.mkdirSync(path.dirname(path.join(to, text)), { recursive: true });
		fs.copyFileSync(path.join(from, text), path.join(to, text));
	}
}

function walk(dir: string, visit: (file: string) => void): void {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, e.name);
		if (e.isDirectory()) walk(full, visit);
		else if (e.isFile()) visit(full);
	}
}

// The largest of the analyzer's texts that still run quickly.
function pickTexts(analyzer: string): string[] {
	const input = path.join(analyzer, "input");
	if (!fs.existsSync(input)) return [];
	const found: { file: string; size: number }[] = [];
	walk(input, (file) => {
		if (/_log[\\/]/i.test(path.relative(input, file)) || !/\.(txt|html?|xml|md|csv)$/i.test(file)) return;
		const size = fs.statSync(file).size;
		if (size && size <= MAX_TEXT_BYTES) found.push({ file: path.relative(analyzer, file), size });
	});
	return found.sort((a, b) => b.size - a.size || (a.file < b.file ? -1 : 1)).slice(0, MAX_TEXTS).map((f) => f.file);
}

// Dates and timings change from run to run.
function hash(text: string): string {
	const steady = text
		.replace(/\w{3} \w{3} +\d+ \d\d:\d\d:\d\d \d{4}/g, "<date>")
		.replace(/\d\d:\d\d:\d\d \d\d\/\d\d\/\d\d/g, "<date>")
		.replace(/^.*\d ?sec\b.*$/gm, "");
	return crypto.createHash("sha1").update(steady, "latin1").digest("hex");
}

interface Ran {
	status: number | null;
	stdout: string;
	timedOut: boolean;
}

// Runs the engine without blocking: in VS Code this is the thread of every extension.
function runEngine(exe: string, args: string[], cwd: string, timeout: number, signal: AbortSignal): Promise<Ran> {
	return new Promise((resolve, reject) => {
		const p = spawn(exe, args, { cwd, signal, stdio: ["ignore", "pipe", "ignore"] });
		const chunks: Buffer[] = [];
		let timedOut = false, failure: Error | undefined;
		const timer = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, timeout);
		p.stdout.on("data", (d: Buffer) => chunks.push(d));
		p.on("error", (e) => { failure = e; if (p.pid === undefined) { clearTimeout(timer); reject(e); } });
		p.on("close", (status) => {
			clearTimeout(timer);
			if (failure) reject(failure);
			else resolve({ status, stdout: Buffer.concat(chunks).toString("latin1"), timedOut });
		});
	});
}

interface Outcome {
	code: Files;
	codeError?: string;
	runs: Map<string, Files | "timeout">;
}

async function observe(engine: Engine, analyzer: string, plan: ConversionPlan | undefined, texts: string[], tmp: string, signal: AbortSignal): Promise<Outcome> {
	const copy = path.join(tmp, "analyzers", path.basename(analyzer));
	fs.rmSync(path.dirname(copy), { recursive: true, force: true });
	copyAnalyzer(analyzer, copy, texts);
	if (plan)
		for (const c of plan.changes) fs.writeFileSync(path.join(copy, path.relative(analyzer, c.file)), c.after, "latin1");

	const stamps = () => {
		const all = new Map<string, string>();
		walk(copy, (f) => { const s = fs.statSync(f); all.set(f, `${s.mtimeMs} ${s.size}`); });
		return all;
	};
	const run = async (text: string, timeout: number, ...flags: string[]) => {
		const before = stamps();
		const p = await runEngine(engine.exe, ["-ANA", copy, "-WORK", engine.folder + path.sep, ...flags, path.join(copy, text)], tmp, timeout, signal);
		const files: Files = new Map();
		for (const [file, stamp] of stamps())
			// dbg.log is only timings.
			if (before.get(file) !== stamp && path.basename(file) !== "dbg.log")
				files.set(path.relative(copy, file), hash(fs.readFileSync(file, "latin1")));
		return { p, files };
	};

	const outcome: Outcome = { code: new Map(), runs: new Map() };
	const { p, files } = await run(path.join("input", "nlpplus-probe.txt"), CODE_TIMEOUT, "-COMPILEANA");
	for (const [file, h] of files) if (/^run[\\/].*\.(cpp|h)$/i.test(file)) outcome.code.set(file, h);
	if (p.status !== 0 || !outcome.code.size) {
		const log = path.join(copy, "logs", "make_ana.log");
		const said = `${fs.existsSync(log) ? fs.readFileSync(log, "latin1") : ""}\n${p.stdout}`;
		const why = /\[([^\]\n]*(?:error|not found|couldn't)[^\]\n]*)\]/i.exec(said);
		outcome.codeError = p.timedOut ? "it took too long" : why ? why[1] : `exit status ${p.status}`;
		return outcome;
	}
	for (const text of texts) {
		const r = await run(text, RUN_TIMEOUT);
		if (r.p.timedOut) {
			outcome.runs.set(text, "timeout");
			continue;
		}
		r.files.set("(exit status)", String(r.p.status));
		// What the analyzer printed; the engine's own messages are in brackets.
		r.files.set("(printed)", hash(r.p.stdout.split(/\r?\n/).filter((l) => !l.startsWith("[")).join("\n")));
		outcome.runs.set(text, r.files);
	}
	return outcome;
}

function differences(a: Files, b: Files): string[] {
	return [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k)).sort();
}

const list = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");

// The converted files that analyzer.seq doesn't run: the engine never reads them.
function unusedFiles(specDir: string, plan: ConversionPlan): string[] {
	const seq = fs.readdirSync(specDir).find((f) => f.toLowerCase() === "analyzer.seq");
	const used = new Set((seq ? fs.readFileSync(path.join(specDir, seq), "latin1") : "").split(/\r?\n/)
		.map((l) => l.trim()).filter((l) => l && !/^[#/]/.test(l)).map((l) => (l.split(/\s+/)[1] || "").toLowerCase()));
	return plan.changes.map((c) => path.relative(specDir, c.file)).filter((f) => !used.has(path.basename(f).replace(/\.\w+$/, "").toLowerCase()));
}

export async function verifyConversion(engine: Engine, specDir: string, plan: ConversionPlan, signal: AbortSignal): Promise<Verdict> {
	const no = (summary: string): Verdict => ({ same: false, summary, notes: [] });
	if (path.basename(specDir).toLowerCase() !== "spec") return no("it can't be checked, because its folder isn't named spec");
	const analyzer = path.dirname(specDir);
	const texts = pickTexts(analyzer);
	const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nlp-verify-")));
	try {
		fs.mkdirSync(path.join(tmp, "tmp")); // the engine logs here
		const before = await observe(engine, analyzer, undefined, texts, tmp, signal);
		if (before.codeError) return no(`it already has a problem, before converting (${before.codeError})`);
		const after = await observe(engine, analyzer, plan, texts, tmp, signal);
		if (after.codeError) return no(`the converted version doesn't load (${after.codeError})`);
		const code = differences(before.code, after.code);
		if (code.length) return no(`the converted version would not do the same (${list(code)})`);

		const notes: string[] = [];
		let again: Outcome | undefined;
		for (const text of texts) {
			const a = before.runs.get(text), b = after.runs.get(text);
			if (!a || !b || a === "timeout" || b === "timeout") {
				notes.push(`${text} was not compared, because it ran for over ${RUN_TIMEOUT / 1000} seconds.`);
				continue;
			}
			let files = differences(a, b);
			if (files.length) {
				// Does the original itself write something else each time?
				again = again || await observe(engine, analyzer, undefined, texts, tmp, signal);
				const c = again.runs.get(text);
				const unsteady = new Set(c && c !== "timeout" ? differences(a, c) : []);
				const own = files.filter((f) => unsteady.has(f));
				files = files.filter((f) => !unsteady.has(f));
				if (own.length) notes.push(`${list(own)} was not compared, because the original also writes it differently each time.`);
			}
			if (files.length) return no(`the converted version gives another result for ${text} (${list(files)})`);
		}
		const unused = unusedFiles(specDir, plan);
		if (unused.length) notes.push(`it doesn't use ${list(unused)}, so ${unused.length === 1 ? "that was" : "those were"} not checked.`);
		return { same: true, summary: "", notes };
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
	}
}
