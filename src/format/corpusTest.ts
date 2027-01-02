// Corpus test harness for the NLP++ formatter foundation.
//
// Runs the core invariants over a large tree of real .nlp files with plain Node
// (no VSCode/Electron). Usage after `npm run compile`:
//
//   node dist/format/corpusTest.js [dir ...]
//
// Defaults to scanning c:\git if no dirs are given. Checks, per file:
//   1. tokenizer round-trip : detokenize(tokenize(src)) === src   (lossless)
//   2. region round-trip    : regions.join('') === src            (lossless partition)
// Once printers exist this harness also gains an idempotency check.

import * as fs from "fs";
import * as path from "path";
import { tokenize, detokenize } from "./tokenizer";
import { splitRegions } from "./regions";
import { formatDocument, formatRegionsInRange } from "./formatter";
import { RegionKind, TokenKind } from "./types";
import { convertToDotVariables } from "./dotVariables";

interface Failure {
	file: string;
	check: string;
	detail: string;
}

function walk(dir: string, out: string[]): void {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const e of entries) {
		if (e.name === "node_modules" || e.name === ".git") continue;
		const full = path.join(dir, e.name);
		if (e.isDirectory()) walk(full, out);
		else if (e.isFile() && (e.name.endsWith(".nlp") || e.name.endsWith(".pat"))) out.push(full);
	}
}

// Locate the first offset where two strings diverge, with a little context.
function firstDiff(a: string, b: string): string {
	const len = Math.min(a.length, b.length);
	let i = 0;
	while (i < len && a[i] === b[i]) i++;
	const ctx = (s: string) => JSON.stringify(s.slice(Math.max(0, i - 20), i + 20));
	return `at offset ${i} (len ${a.length} vs ${b.length}); got ${ctx(a)} vs src ${ctx(b)}`;
}

// What formatting must keep: the code without white space, and the text of the
// comments without the "### (N)" that the formatter writes. It must also keep two
// words apart that were apart, so each word of the result has to be one that the
// source has at that place, perhaps cut at an operator.
function meaning(src: string): string {
	return tokenize(src)
		.filter((t) => ![TokenKind.Whitespace, TokenKind.Newline, TokenKind.LineComment, TokenKind.BlockComment].includes(t.kind))
		.map((t) => t.text).join("\0")
		.replace(/\0(?=[=<>!&|+\-*/%])|(?<=[=<>!&|+\-*/%])\0/g, "");
}
function comments(src: string): string {
	return tokenize(src)
		.filter((t) => t.kind === TokenKind.LineComment || t.kind === TokenKind.BlockComment)
		.map((t) => t.text.replace(/^#+/, "").replace(/\(\d+\)/g, "").replace(/\s+/g, "")).join("");
}

function main(): void {
	// --min N fails the run if fewer than N files were found. The empty-corpus
	// check below catches a corpus that vanished entirely; this catches one that
	// merely shrank -- which is what happened when CI cloned the analyzer repos
	// without their submodules and verified 376 files while reporting success.
	const argv = process.argv.slice(2);
	const dirs: string[] = [];
	let min = 0;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--min") {
			min = parseInt(argv[++i], 10) || 0;
			continue;
		}
		dirs.push(argv[i]);
	}
	if (dirs.length === 0) dirs.push("c:\\git");

	const files: string[] = [];
	for (const d of dirs) walk(d, files);

	const failures: Failure[] = [];
	let ok = 0;

	// @POSTCODE (engine 4.2.19) is a code region of its own. Before it was a
	// region keyword its body was folded into the @RULES above it.
	{
		const sample = '@RULES\n_x <- _xALPHA @@\n@POSTCODE\nif (1) {\nG("a") = 1;\n}\n';
		const markers = splitRegions(sample)
			.filter((r) => r.marker)
			.map((r) => r.marker + ":" + RegionKind[r.kind])
			.join(" ");
		if (markers !== "@RULES:Rules @POSTCODE:Code")
			failures.push({ file: "(inline @POSTCODE sample)", check: "regions", detail: markers });
	}

	// The body of a for without braces (engine 5.1.7) is indented like the body
	// of a while, and the semicolons in its header do not end the statement.
	{
		const out = formatDocument('@CODE\nfor (L("i") = 0; L("i") < 3; L("i")++)\nG("a") = 1;\nG("b") = 2;\n@@CODE\n');
		if (!/\n[ \t]+G\("a"\) = 1;\nG\("b"\) = 2;\n/.test(out))
			failures.push({ file: "(inline for sample)", check: "format", detail: JSON.stringify(out) });
	}

	// Dot notation (engine 5.2.0) is laid out like the older notation, also when a
	// variable has the name of a keyword.
	{
		const old = '@CODE\nif (N("x",2)) {\nL("if") = 1;\n}\nfor (L("i") = 0; L("i") < 3; L("i")++)\nG("a b") = N(2);\nL("else") = 2;\n@@CODE\n';
		const dot = convertToDotVariables(old).text;
		const out = formatDocument(dot);
		if (dot === old || out !== convertToDotVariables(formatDocument(old)).text || formatDocument(out) !== out)
			failures.push({ file: "(inline dot notation sample)", check: "format", detail: JSON.stringify(out) });
	}

	// Spacing, "} else", comments next to a word or after the "@@", line ends.
	const samples: Array<[string, string, string]> = [
		["confidence operator", '@CODE\nL.a=L.b%%L.c%2;\nL.a%%=5;\nL.a  %%  5;\n',
			'@CODE\nL.a = L.b %% L.c % 2;\nL.a %%= 5;\nL.a %% 5;\n'],
		["operators", '@CODE\nif(L.a==1&&!L.b||L.c<=-2)\nG.x=L.a+1;\nL.out<<"a=b"<<N1.$text; L.i+=2;\n',
			'@CODE\nif (L.a == 1 && !L.b || L.c <= -2)\n\tG.x = L.a + 1;\nL.out << "a=b" << N1.$text; L.i += 2;\n'],
		["arithmetic", '@CODE\nX2.n = N2.$text+" "+N3.$text;\nX.b =  (L.a+1)*2-L.c/-3%4;\nX.c   =\tL.a -1;\nL.out << "a"+\n+"b";\n',
			'@CODE\nX2.n = N2.$text + " " + N3.$text;\nX.b = (L.a + 1) * 2 - L.c / -3 % 4;\nX.c = L.a - 1;\nL.out << "a" +\n+ "b";\n'],
		["signs", '@CODE\nL.a  = 1e-5*-L.b--;\nwhile (L.i++<3) f(L.a,-1);\nif (!L.a&&!f(-1)) return -1;\nL.b = 1;    # x=1\n',
			'@CODE\nL.a = 1e-5 * -L.b--;\nwhile (L.i++ < 3) f(L.a,-1);\nif (!L.a && !f(-1)) return -1;\nL.b = 1;    # x=1\n'],
		["comment column", '@CODE\nL.b=1;    # one\nL.bbb = 1; # two\n', '@CODE\nL.b = 1;  # one\nL.bbb = 1; # two\n'],
		["else", '@CODE\nif (L.a) {\nf();\n} else if(L.b) {\ng();\n} else\nh();\n', '@CODE\nif (L.a)\n{\n\tf();\n}\nelse if (L.b)\n{\n\tg();\n}\nelse\n\th();\n'],
		["@PRE range", '@PRE\n<2,3> varz("a");\n', '@PRE\n<2,3> varz("a");\n'],
		["escaped =", '@RULES\n_a <-\n\t_xWILD [min =1 match=(\\/ \\= \\?)]\n\t@@\n', '@RULES\n_a <-\n\t_xWILD [min =1 match=(\\/ \\= \\?)]\t### (1)\n\t@@\n'],
		["fail =( and _a<-", '@RULES\n_a<-\n\t_xWILD [fail =(_xEND)]\n\t@@\n', '@RULES\n_a <-\n\t_xWILD [fail=(_xEND)]\t### (1)\n\t@@\n'],
		["comment after <-", '@RULES\n_a <-\t### (2)\n\tb\n\t@@\n_a <- # why\n\tb @@\n', '@RULES\n_a <-\n\tb\t### (1)\n\t@@\n_a <-\t# why\n\tb\t### (1)\n\t@@\n'],
		["glued comment", '@RULES\n_a <-\n\t_b### (1)\n\t@@\n', '@RULES\n_a <-\n\t_b\t### (1)\n\t@@\n'],
		["comment after @@", '@RULES\n_a <- b @@ # why\n', '@RULES\n_a <-\n\tb\t### (1)\n\t@@\t# why\n'],
		["line ends", '@NODES _ROOT  \n@RULES\n_a <- \\  @@', '@NODES _ROOT\n@RULES\n_a <- \\  @@\n'],
	];
	for (const [name, src, want] of samples) {
		const out = formatDocument(src);
		if (out !== want) failures.push({ file: `(inline sample: ${name})`, check: "format", detail: JSON.stringify(out) });
	}

	let changed = 0; // files whose formatting differs from the original

	for (const file of files) {
		let src: string;
		try {
			src = fs.readFileSync(file, "utf8");
		} catch (err) {
			failures.push({ file, check: "read", detail: String(err) });
			continue;
		}

		let fileOk = true;

		// 1. Tokenizer round-trip.
		try {
			const round = detokenize(tokenize(src));
			if (round !== src) {
				failures.push({ file, check: "tokenize", detail: firstDiff(round, src) });
				fileOk = false;
			}
		} catch (err) {
			failures.push({ file, check: "tokenize-throw", detail: String(err) });
			fileOk = false;
		}

		// 2. Region round-trip.
		try {
			const round = splitRegions(src).map((r) => r.text).join("");
			if (round !== src) {
				failures.push({ file, check: "regions", detail: firstDiff(round, src) });
				fileOk = false;
			}
		} catch (err) {
			failures.push({ file, check: "regions-throw", detail: String(err) });
			fileOk = false;
		}

		// 3. Idempotency: formatting already-formatted output is a no-op.
		try {
			const once = formatDocument(src);
			const twice = formatDocument(once);
			if (once !== src) changed++;
			if (once !== twice) {
				failures.push({ file, check: "idempotency", detail: firstDiff(twice, once) });
				fileOk = false;
			}
		} catch (err) {
			failures.push({ file, check: "format-throw", detail: String(err) });
			fileOk = false;
		}

		// 3b. Formatting changes the layout only.
		try {
			const out = formatDocument(src);
			for (const [check, of] of [["code-kept", meaning], ["comments-kept", comments]] as const) {
				if (of(out) !== of(src)) {
					failures.push({ file, check, detail: firstDiff(of(out), of(src)) });
					fileOk = false;
				}
			}
		} catch { /* reported above */ }

		// 4. Range formatting over the whole document must equal a full format.
		// The range path formats per-region and returns replace edits; applying
		// them across [0, len) should reconstruct formatDocument(src) exactly.
		try {
			const edits = formatRegionsInRange(src, 0, src.length)
				.sort((a, b) => b.start - a.start); // apply right-to-left to keep offsets valid
			let ranged = src;
			for (const e of edits) ranged = ranged.slice(0, e.start) + e.newText + ranged.slice(e.end);
			if (ranged !== formatDocument(src)) {
				failures.push({ file, check: "range-vs-full", detail: firstDiff(ranged, formatDocument(src)) });
				fileOk = false;
			}
		} catch (err) {
			failures.push({ file, check: "range-throw", detail: String(err) });
			fileOk = false;
		}

		if (fileOk) ok++;
	}

	console.log(`\nScanned ${files.length} files across: ${dirs.join(", ")}`);

	// A corpus of nothing satisfies every invariant. Without this the harness is a
	// green check that proves nothing -- exactly what happens in CI if the corpus
	// checkout fails or a path argument is wrong.
	if (files.length === 0) {
		console.log(`\nNo .nlp or .pat files found. Nothing was verified.`);
		process.exitCode = 1;
		return;
	}

	if (min && files.length < min) {
		console.log(
			`\nExpected at least ${min} files but found ${files.length}. ` +
			`The corpus is incomplete -- check that every repo cloned, including its submodules.`
		);
		process.exitCode = 1;
		return;
	}

	console.log(`  passed: ${ok}`);
	console.log(`  failed: ${files.length - ok}`);
	console.log(`  reformatted (differ from original): ${changed}`);

	if (failures.length) {
		const byCheck: Record<string, number> = {};
		for (const f of failures) byCheck[f.check] = (byCheck[f.check] || 0) + 1;
		console.log(`\nFailures by check:`);
		for (const [k, v] of Object.entries(byCheck)) console.log(`  ${k}: ${v}`);

		console.log(`\nFirst ${Math.min(20, failures.length)} failures:`);
		for (const f of failures.slice(0, 20)) {
			console.log(`  [${f.check}] ${f.file}`);
			console.log(`      ${f.detail}`);
		}
	} else {
		console.log(`\nAll invariants hold. Foundation is lossless across the corpus.`);
	}

	// Use exitCode (not process.exit) so buffered stdout is fully flushed when
	// output is redirected to a file or pipe.
	process.exitCode = failures.length ? 1 : 0;
}

main();
