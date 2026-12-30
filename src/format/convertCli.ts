// nlpplus-convert-variables: convert every analyzer under some folders to dot
// notation. Shipped in the nlpplus-language-server npm package.

import * as fs from "fs";
import * as path from "path";
import { DOT_VARIABLES_ENGINE } from "./dotVariables";
import { ConversionPlan, findSpecFolders, planConversion, writeConversion } from "./convertFiles";
import { Engine, engineProblem, findEngine, findOldPins, openEngine, projectOf } from "./engineCheck";
import { Verdict, verifyConversion } from "./verifyConversion";

const USAGE = `Usage: nlpplus-convert-variables <folder>... [--verify] [--write]

Converts the variables of every NLP++ analyzer at or under each folder to dot
notation: L("con") becomes L.con, and N("pos",2) becomes N2.pos. An analyzer is
a folder with an analyzer.seq, usually named spec.

  --write            Change the files. Without it, only shows what would change.
  --verify           Check on a copy that each converted analyzer does what it did:
                     the engine must generate the same C++ from it, and get the same
                     results from up to 3 of its own input texts. With --write, only
                     the analyzers that pass are changed. This runs the analyzers.
  --no-runs          With --verify, compare the generated C++ only. Runs no analyzer.
  --engine <folder>  The engine to verify with: the folder with nlp.exe and data.
                     Default: $NLP_ENGINE, or the one of the VS Code extension.
  --ignore-pins      Write even if the project asks for an engine that is too old.
  -h, --help         Show this help.
  -v, --version

The result needs NLP++ engine ${DOT_VARIABLES_ENGINE} or later. If the project (the git repository of
the folder) pins an older engine, as in NLPPlus==2.2.23, nothing is written.
There is no undo, so commit first.
Exits 0 when done, 1 when something could not be converted, read or verified, 2
for bad arguments.`;

const FLAGS = ["--write", "--verify", "--no-runs", "--ignore-pins"];

export function main(argv: string[], out: (line: string) => void, err: (line: string) => void): number {
	if (argv.includes("-h") || argv.includes("--help")) {
		out(USAGE);
		return 0;
	}
	const folders: string[] = [];
	let engineFolder: string | undefined, bad: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--engine") {
			engineFolder = argv[++i];
			if (!engineFolder || engineFolder.startsWith("-")) bad = "--engine needs a folder";
		} else if (!argv[i].startsWith("-")) folders.push(argv[i]);
		else if (!FLAGS.includes(argv[i])) bad = `Unknown option ${argv[i]}`;
	}
	const write = argv.includes("--write"), verify = argv.includes("--verify");
	if (!verify && (engineFolder || argv.includes("--no-runs"))) bad = bad || "--engine and --no-runs go with --verify";
	if (bad || !folders.length) {
		err(`${bad || "No folder given"}\n`);
		err(USAGE);
		return 2;
	}

	const specs = new Set<string>();
	for (const folder of folders) {
		if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
			err(`Not a folder: ${folder}`);
			return 2;
		}
		try {
			for (const spec of findSpecFolders(path.resolve(folder))) specs.add(spec);
		} catch (e) {
			err(`Could not read ${folder}: ${e instanceof Error ? e.message : e}`);
			return 1;
		}
	}
	if (!specs.size) {
		err("No analyzers found: no folder here has an analyzer.seq.");
		return 1;
	}

	let engine: Engine | undefined;
	if (verify) {
		try {
			engine = engineFolder ? openEngine(engineFolder) : findEngine();
		} catch (e) {
			err(e instanceof Error ? e.message : String(e));
			return 1;
		}
		const problem = engine ? engineProblem(engine) : "No NLP++ engine found to verify with. Give its folder with --engine.";
		if (!engine || problem) {
			err(problem!);
			return 1;
		}
		out(`Verifying with engine ${engine.version}: ${engine.exe}\n`);
	}

	const pins = [...new Set(folders.map(projectOf))].flatMap(findOldPins);
	if (pins.length) {
		err(`This project asks for an engine that can't read dot notation:`);
		for (const p of pins) err(`  ${path.relative(process.cwd(), p.file) || p.file}:${p.line}: ${p.text}  (needs ${p.needs} or later)`);
		if (write && !argv.includes("--ignore-pins")) {
			err(`Nothing was changed. Update it first, or use --ignore-pins if these analyzers don't run on it.`);
			return 1;
		}
		err("");
	}

	let unverified = 0;
	let variables = 0, files = 0, analyzers = 0, skipped = 0, failed = 0;
	for (const spec of specs) {
		const name = path.relative(process.cwd(), spec) || ".";
		let plan: ConversionPlan;
		let verdict: Verdict | undefined;
		try {
			plan = planConversion(spec);
			if (engine && plan.changes.length) {
				verdict = verifyConversion(engine, spec, plan, !argv.includes("--no-runs"));
				if (!verdict.same) {
					err(`${name}: ${verdict.summary}${write ? ". Not converted" : ""}`);
					unverified++;
					continue;
				}
			}
			if (write) writeConversion(plan);
		} catch (e) {
			err(`${name}: not converted: ${e instanceof Error ? e.message : e}`);
			failed++;
			continue;
		}
		if (plan.changes.length) {
			analyzers++;
			files += plan.changes.length;
			variables += plan.converted;
			out(`${name}: ${plan.converted} variables in ${plan.changes.length} files${verdict ? ` (${verdict.summary})` : ""}`);
			if (verdict) for (const n of verdict.notes) out(`  ${n}`);
		}
		skipped += plan.skipped.length;
		for (const s of plan.skipped) out(`  left as is: ${path.join(name, s)}`);
	}

	out("");
	out(`${write ? "Converted" : "Would convert"} ${variables} variables in ${files} files of ${analyzers} analyzers (${specs.size} found).`);
	if (skipped) out(`${skipped} variables left in the older notation, which still works.`);
	if (unverified) err(`${unverified} analyzers did not pass --verify${write ? " and were not changed" : ""}.`);
	if (failed) err(`${failed} analyzers could not be converted.`);
	if (!write && variables) out(`Nothing was changed. Commit your work, then run again with --write.`);
	return failed || unverified ? 1 : 0;
}
