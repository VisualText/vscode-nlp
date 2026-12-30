// nlpplus-convert-variables: convert every analyzer under some folders to dot
// notation. Shipped in the nlpplus-language-server npm package.

import * as fs from "fs";
import * as path from "path";
import { DOT_VARIABLES_ENGINE } from "./dotVariables";
import { ConversionPlan, findSpecFolders, planConversion, writeConversion } from "./convertFiles";

const USAGE = `Usage: nlpplus-convert-variables <folder>... [--write]

Converts the variables of every NLP++ analyzer at or under each folder to dot
notation: L("con") becomes L.con, and N("pos",2) becomes N2.pos. An analyzer is
a folder with an analyzer.seq, usually named spec.

  --write      Change the files. Without it, only shows what would change.
  -h, --help   Show this help.
  -v, --version

The result needs NLP++ engine ${DOT_VARIABLES_ENGINE} or later. There is no undo, so commit first.
Exits 0 when done, 1 when something could not be converted or read, 2 for bad
arguments.`;

export function main(argv: string[], out: (line: string) => void, err: (line: string) => void): number {
	if (argv.includes("-h") || argv.includes("--help")) {
		out(USAGE);
		return 0;
	}
	const unknown = argv.find((a) => a.startsWith("-") && a !== "--write");
	const folders = argv.filter((a) => !a.startsWith("-"));
	if (unknown || !folders.length) {
		err(unknown ? `Unknown option ${unknown}\n` : "No folder given\n");
		err(USAGE);
		return 2;
	}
	const write = argv.includes("--write");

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

	let variables = 0, files = 0, analyzers = 0, skipped = 0, failed = 0;
	for (const spec of specs) {
		const name = path.relative(process.cwd(), spec) || ".";
		let plan: ConversionPlan;
		try {
			plan = planConversion(spec);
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
			out(`${name}: ${plan.converted} variables in ${plan.changes.length} files`);
		}
		skipped += plan.skipped.length;
		for (const s of plan.skipped) out(`  left as is: ${path.join(name, s)}`);
	}

	out("");
	out(`${write ? "Converted" : "Would convert"} ${variables} variables in ${files} files of ${analyzers} analyzers (${specs.size} found).`);
	if (skipped) out(`${skipped} variables left in the older notation, which still works.`);
	if (failed) err(`${failed} analyzers could not be converted.`);
	if (!write && variables) out(`Nothing was changed. Commit your work, then run again with --write.`);
	return failed ? 1 : 0;
}
