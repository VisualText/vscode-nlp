// Which NLP++ engine an analyzer will meet: the one on this computer, and the
// ones a project pins. An engine that is too old reads dot notation as a syntax
// error, so both are asked before an analyzer is converted.

import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { DOT_VARIABLES_ENGINE } from "./dotVariables";

// The first packages whose engine and grammar both read dot notation. (npm 1.3.105
// had engine 5.2.0 with an old grammar.)
const FIRST_PIP = "2.2.109";
const FIRST_NPM = "1.3.106";

export interface Engine {
	exe: string;
	folder: string; // the engine folder, the one with data/
	version: string;
}

function compareVersions(a: string, b: string): number {
	const [x, y] = [a, b].map((v) => v.split(".").map(Number));
	for (let i = 0; i < Math.max(x.length, y.length); i++)
		if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
	return 0;
}

// ---- the engine on this computer -------------------------------------------

const EXE_NAMES = ["nlp.exe", "nlpw.exe", "nlp", "bin/Release/nlp.exe", "bin/nlp.exe", "bin/nlp"];

function isFile(p: string): boolean {
	try { return fs.statSync(p).isFile(); } catch { return false; }
}

// An engine from its folder or its executable. Throws an Error to show when there is none.
export function openEngine(where: string): Engine {
	const given = path.resolve(where);
	const exe = isFile(given) ? given : EXE_NAMES.map((n) => path.join(given, n)).find(isFile);
	if (!exe) throw new Error(`No NLP++ engine at ${where}`);
	let folder = path.dirname(exe);
	while (!fs.existsSync(path.join(folder, "data", "rfb", "spec"))) {
		const up = path.dirname(folder);
		if (up === folder) throw new Error(`The engine ${exe} has no data folder`);
		folder = up;
	}
	const run = spawnSync(exe, ["--version"], { encoding: "latin1", timeout: 30000, stdio: ["ignore", "pipe", "ignore"] });
	const version = /^\s*v?(\d+\.\d+\.\d+)\s*$/m.exec(run.stdout || "");
	if (!version) throw new Error(`The engine ${exe} doesn't run${run.error ? `: ${run.error.message}` : ""}`);
	return { exe, folder, version: version[1] };
}

// Without a folder: $NLP_ENGINE, or the newest engine of the VS Code extension.
export function findEngine(): Engine | undefined {
	if (process.env.NLP_ENGINE) return openEngine(process.env.NLP_ENGINE);
	let best: Engine | undefined;
	for (const editor of [".vscode", ".vscode-server", ".vscode-insiders", ".cursor"]) {
		const extensions = path.join(os.homedir(), editor, "extensions");
		if (!fs.existsSync(extensions)) continue;
		for (const name of fs.readdirSync(extensions)) {
			if (!/^dehilster\.nlp-\d/.test(name)) continue;
			try {
				const engine = openEngine(path.join(extensions, name, "nlp-engine"));
				if (!best || compareVersions(engine.version, best.version) > 0) best = engine;
			} catch { /* an extension that never downloaded its engine */ }
		}
	}
	return best;
}

// Why an engine can't read dot notation, or undefined when it can.
export function engineProblem(engine: Engine): string | undefined {
	if (compareVersions(engine.version, DOT_VARIABLES_ENGINE) < 0)
		return `The engine ${engine.exe} is ${engine.version}. Dot notation needs ${DOT_VARIABLES_ENGINE} or later.`;
	// The grammar is data, and can be older than the program.
	if (!fs.existsSync(path.join(engine.folder, "data", "rfb", "spec", "dotvar.nlp")))
		return `The engine ${engine.exe} is ${engine.version}, but the grammar in its data folder is older and can't read dot notation.`;
	return undefined;
}

// ---- the engines a project pins ---------------------------------------------

export interface OldPin {
	file: string;
	line: number;
	text: string;
	needs: string;
}

// The highest version a pin allows is below `first`. Unpinned is not old.
function pipIsOld(spec: string): boolean {
	return spec.split(",").some((part) => {
		const m = /^\s*(===?|~=|<=|<)\s*v?(\d+(?:\.\d+)*)(\.\*)?/.exec(part);
		if (!m) return false;
		const [, op, version, any] = m;
		if (op === "<") return compareVersions(version, FIRST_PIP) <= 0;
		const release = version.split(".").map(Number);
		if (op === "~=") return belowSeries(release.slice(0, -1), FIRST_PIP);
		if (any) return belowSeries(release, FIRST_PIP);
		return compareVersions(version, FIRST_PIP) < 0;
	});
}

// Every version that starts with `series` is below `first`.
function belowSeries(series: number[], first: string): boolean {
	const start = first.split(".").map(Number).slice(0, series.length);
	return compareVersions(series.join("."), start.join(".")) < 0;
}

function npmIsOld(spec: string): boolean {
	const m = /^([~^]?)v?(\d+)\.(\d+)\.(\d+)$/.exec(spec.trim());
	if (!m) return false;
	if (!m[1]) return compareVersions(spec.trim().replace(/^v/, ""), FIRST_NPM) < 0;
	return belowSeries(m[1] === "^" ? [Number(m[2])] : [Number(m[2]), Number(m[3])], FIRST_NPM);
}

const PROJECT_FILE = /^(.*requirements.*\.(txt|in)|constraints.*\.txt|pyproject\.toml|setup\.(py|cfg)|Pipfile|environment\.ya?ml|package\.json|package-lock\.json|(uv|poetry)\.lock|.*Dockerfile.*|.*\.(ya?ml|sh|ps1))$/i;
const SKIP_FOLDER = /^(\.git|node_modules|site-packages|\.?venv|input|output|logs|kb|.*_log)$/i;

export function oldPinsIn(name: string, text: string): { line: number; text: string; needs: string }[] {
	const found: { line: number; text: string; needs: string }[] = [];
	const lines = text.split(/\r?\n/);
	const pip = `NLPPlus ${FIRST_PIP}`, npm = `nlpplus ${FIRST_NPM}`;
	lines.forEach((line, i) => {
		const add = (needs: string) => found.push({ line: i + 1, text: line.trim(), needs });
		let m: RegExpExecArray | null;
		if (/^package(-lock)?\.json$/i.test(name)) {
			if ((m = /"nlpplus"\s*:\s*"([^"]+)"/.exec(line)) && npmIsOld(m[1])) add(npm);
			else if (/"node_modules\/nlpplus"\s*:/.test(line) && (m = /"version"\s*:\s*"([^"]+)"/.exec(lines[i + 1] || "")) && npmIsOld(m[1])) add(npm);
			return;
		}
		if (/^\s*(#|\/\/)/.test(line)) return;
		if (/\.lock$/i.test(name)) {
			if (/^name = "nlpplus"$/i.test(line) && (m = /^version = "([^"]+)"/.exec(lines[i + 1] || "")) && pipIsOld(`==${m[1]}`)) add(pip);
			return;
		}
		// NLPPlus==2.2.23, and Pipfile's and poetry's NLPPlus = "==2.2.23" or "2.2.23"
		if ((m = /\bnlpplus(?:\[[^\]]*\])?\s*((?:===?|~=|<=?|>=?|!=)\s*[\w.*]+(?:\s*,\s*(?:===?|~=|<=?|>=?|!=)\s*[\w.*]+)*)/i.exec(line)) && pipIsOld(m[1])) add(pip);
		else if ((m = /^\s*nlpplus\s*=\s*"([^"]+)"/i.exec(line)) && pipIsOld(/^\d/.test(m[1]) ? `==${m[1]}` : m[1])) add(pip);
		else if ((m = /\bnlpplus@(\d+\.\d+\.\d+)/.exec(line)) && npmIsOld(m[1])) add(npm);
		else if ((m = /nlp-engine[\w-]*\/releases\/download\/v?(\d+\.\d+\.\d+)/i.exec(line)) && compareVersions(m[1], DOT_VARIABLES_ENGINE) < 0) add(`engine ${DOT_VARIABLES_ENGINE}`);
	});
	return found;
}

// The project of a folder is its git repository, or the folder itself.
export function projectOf(folder: string): string {
	for (let dir = path.resolve(folder); ; dir = path.dirname(dir)) {
		if (fs.existsSync(path.join(dir, ".git"))) return dir;
		if (dir === path.dirname(dir)) return path.resolve(folder);
	}
}

export function findOldPins(project: string): OldPin[] {
	const found: OldPin[] = [];
	const visit = (dir: string) => {
		let entries: fs.Dirent[];
		try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				if (!SKIP_FOLDER.test(e.name)) visit(full);
			} else if (e.isFile() && PROJECT_FILE.test(e.name)) {
				try {
					for (const pin of oldPinsIn(e.name, fs.readFileSync(full, "latin1"))) found.push({ file: full, ...pin });
				} catch { /* unreadable: nothing to learn from it */ }
			}
		}
	};
	visit(project);
	return found;
}
