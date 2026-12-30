// nlpplus-convert-variables: convert every analyzer under some folders to dot
// notation. Shipped in the nlpplus-language-server npm package.
//
// NLPPlus, the Python package, has the same command: nlpplus convert.

import * as fs from "fs";
import * as readline from "readline";
import { checkAnalyzers, convertAnalyzers, count, findAnalyzers, hasWork, isReady, pinLines, report, staysAsIs } from "./convertJob";
import { DOT_VARIABLES_ENGINE } from "./dotVariables";
import { Engine, engineProblem, findEngine, findOldPins, openEngine, projectOf } from "./engineCheck";

const USAGE = `Usage: nlpplus-convert-variables [folder]

Converts the NLP++ analyzers in a folder to dot notation: L("con") becomes L.con,
and N("pos",2) becomes N2.pos. Without a folder, it uses the current one.

It first checks, on a copy, that each analyzer still gives the same results. Then
it asks before it changes anything. The originals are saved in a backup folder.

For scripts:
  --yes              Convert without asking.
  --engine <folder>  Check with this NLP++ engine, ${DOT_VARIABLES_ENGINE} or later. Otherwise it
                     uses $NLP_ENGINE, or the engine of the VS Code extension.
  --no-check         Convert without checking. Needs no engine.
  --ignore-pins      Convert even if the project asks for an engine that is too old.
  -h, --help
  -v, --version

Exits with 0 when all is well, 1 when an analyzer was left alone, and 2 when the
command itself was wrong.`;

export interface Terminal {
	out: (line: string) => void;
	err: (line: string) => void;
	ask?: (question: string) => Promise<boolean>; // without it, nobody is there to answer
}

export const terminal: Terminal = {
	out: (l) => console.log(l),
	err: (l) => console.error(l),
	ask: process.stdin.isTTY && process.stdout.isTTY ? (question) => new Promise((resolve) => {
		const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
		rl.on("close", () => resolve(false)); // Ctrl+C or Ctrl+D is a no
		rl.question(question, (answer) => { resolve(/^\s*y(es)?\s*$/i.test(answer)); rl.close(); });
	}) : undefined,
};

export async function main(argv: string[], { out, err, ask }: Terminal = terminal): Promise<number> {
	const folders: string[] = [];
	let yes = false, check = true, ignorePins = false, engineFolder: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "-h" || arg === "--help") { out(USAGE); return 0; }
		else if (arg === "--yes" || arg === "-y" || arg === "--write") yes = true; // --write: its name in 4.3.22
		else if (arg === "--no-check") check = false;
		else if (arg === "--ignore-pins") ignorePins = true;
		else if (arg === "--engine" && argv[i + 1] && !argv[i + 1].startsWith("-")) engineFolder = argv[++i];
		else if (arg.startsWith("-")) {
			err(arg === "--engine" ? "--engine needs a folder." : `There is no option ${arg}.`);
			err("To see how to use this command: nlpplus-convert-variables --help");
			return 2;
		} else folders.push(arg);
	}
	if (!folders.length) folders.push(process.cwd());
	for (const folder of folders)
		if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
			err(`There is no folder ${folder}`);
			return 2;
		}

	let analyzers;
	try {
		analyzers = findAnalyzers(folders);
	} catch (e) {
		err(`Could not read the folder: ${e instanceof Error ? e.message : e}`);
		return 1;
	}
	if (!analyzers.length) {
		err(`There are no NLP++ analyzers in ${folders.join(", ")}`);
		return 1;
	}
	const work = analyzers.filter(hasWork).length;
	if (!work && !analyzers.some((a) => a.problem)) {
		out(`Found ${count(analyzers.length, "analyzer")}. There is nothing to convert.`);
		return 0;
	}

	const pins = ignorePins ? [] : [...new Set(folders.map(projectOf))].flatMap(findOldPins);
	if (pins.length) {
		err("This project uses an NLP++ engine that is too old to read dot notation:\n");
		for (const l of pinLines(pins, process.cwd())) err(`  ${l}`);
		err("\nUpdate it first, then run this again. Nothing was changed.");
		err("(If these analyzers don't run on that engine, add --ignore-pins.)");
		return 1;
	}

	if (check && work) {
		let engine: Engine | undefined, problem: string | undefined;
		try {
			engine = engineFolder ? openEngine(engineFolder) : findEngine();
			problem = engine ? engineProblem(engine) : "There is no NLP++ engine here to check with. Install the NLP++ extension for VS Code, or add --engine and the engine's folder.";
		} catch (e) {
			problem = e instanceof Error ? e.message : String(e);
		}
		if (!engine || problem) {
			err(`${problem}\nNothing was changed.`);
			return 1;
		}
		out(`Found ${count(analyzers.length, "analyzer")}. Checking that converting changes nothing in what they do...`);
		const stop = new AbortController(), onInterrupt = () => stop.abort();
		process.once("SIGINT", onInterrupt);
		try {
			await checkAnalyzers(engine, analyzers, stop.signal, (done) => { if (ask && work > 1) out(`  checked ${done} of ${work}`); });
		} catch (e) {
			err(stop.signal.aborted ? "\nStopped. Nothing was changed." : `${e instanceof Error ? e.message : e}\nNothing was changed.`);
			return 1;
		} finally {
			process.removeListener("SIGINT", onInterrupt);
		}
	} else out(`Found ${count(analyzers.length, "analyzer")}.`);

	out("");
	for (const l of report(analyzers, check)) out(`  ${l}`);
	const stays = staysAsIs(analyzers);
	if (stays.length) {
		out(`  ${count(stays.length, "variable")} will stay as written, and will still work:`);
		for (const s of stays.slice(0, 5)) out(`    ${s}`);
		if (stays.length > 5) out(`    and ${stays.length - 5} more`);
	}
	out("");

	const ready = analyzers.filter(isReady).length, leftAlone = analyzers.some((a) => a.problem) ? 1 : 0;
	if (!ready) {
		out("Nothing was changed.");
		return leftAlone;
	}
	if (!yes) {
		if (!ask) {
			out("Nothing was changed. To convert, add --yes.");
			return leftAlone;
		}
		if (!await ask(`Convert ${ready === 1 ? "it" : `the ${ready} analyzers`} now? (y/n) `)) {
			out("Nothing was changed.");
			return leftAlone;
		}
	}
	let result;
	try {
		result = convertAnalyzers(analyzers);
	} catch (e) {
		err(`Could not save the originals: ${e instanceof Error ? e.message : e}\nNothing was changed.`);
		return 1;
	}
	for (const a of result.failed) err(`${a.name} was not converted: ${a.problem}`);
	out(`Converted ${count(result.converted.length, "analyzer")}.`);
	out(`The originals are in ${result.backups.join(" and ")}`);
	out("To undo, copy them back over your folder.");
	return leftAlone || result.failed.length ? 1 : 0;
}
