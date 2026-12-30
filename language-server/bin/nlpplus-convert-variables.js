#!/usr/bin/env node
// Converts NLP++ analyzers to dot notation for variables. The code is
// src/format/convertCli.ts, the same conversion the VisualText extension runs.

if (process.argv.includes("--version") || process.argv.includes("-v")) {
	console.log(require("../package.json").version);
	process.exit(0);
}

process.exitCode = require("../dist/convertVariables.js").main(process.argv.slice(2), console.log, console.error);
