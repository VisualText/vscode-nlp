// Code-region reindenter (pure) for @DECL / @CODE / @PRE / @POST / @CHECK.
//
// NLP++ code regions are C-like: brace-nested blocks, `;`-terminated statements,
// and if/else/while control flow (often with a single unbraced body on the next
// line). This reindenter fixes indentation structurally and enforces Allman
// braces. Spaces within a line are only added, never removed (codeSpacing.ts).
// Concretely it:
//   - indents one tab (or tabSize spaces) per brace-nesting level,
//   - dedents lines that begin with `}`,
//   - moves a trailing `{`, and an `else` after a `}`, onto its own line (Allman),
//   - indents a braceless if/else/while body one extra level.
// Brace/`;` detection runs off the tokenizer, so braces inside strings or
// comments never affect depth. The reindenter is idempotent by construction; the
// caller additionally wraps it in a fixpoint safety valve.

import { Token, TokenKind, FormatOptions } from "./types";
import { tokenize } from "./tokenizer";
import { spaceCodeLine } from "./codeSpacing";

// Tokens that carry no structural meaning for indentation.
function isTrivial(t: Token): boolean {
	return t.kind === TokenKind.Whitespace || t.kind === TokenKind.Newline;
}

const CONTROL = new Set(["if", "else", "while", "for"]);

interface Line {
	tokens: Token[];     // all tokens of the line (no trailing newline)
	nonTrivial: Token[]; // structural tokens (no whitespace/newline)
}

// Split the region's tokens into logical lines on Newline tokens. A block
// comment with embedded newlines stays within one logical line (its newlines
// live inside the token text, not as Newline tokens) and is therefore never
// re-indented internally.
function toLines(tokens: Token[]): Line[] {
	const lines: Line[] = [];
	let line: Token[] = [];
	const end = () => {
		lines.push({ tokens: line, nonTrivial: line.filter((t) => !isTrivial(t)) });
		line = [];
	};
	for (const t of tokens) {
		if (t.kind === TokenKind.Newline) end();
		else line.push(t);
	}
	end(); // trailing line (may be empty)
	return lines;
}

// "} else" becomes two lines.
function splitElse(lines: Line[]): Line[] {
	return lines.flatMap((line) => {
		const [first, second] = line.nonTrivial;
		if (!first || !isBrace(first, "}") || second?.kind !== TokenKind.Word || second.text !== "else") return [line];
		const at = line.tokens.indexOf(second);
		return [
			{ tokens: [first], nonTrivial: [first] },
			{ tokens: line.tokens.slice(at), nonTrivial: line.nonTrivial.slice(1) },
		];
	});
}

function indentString(level: number, opts: FormatOptions): string {
	if (level <= 0) return "";
	return opts.useTabs ? "\t".repeat(level) : " ".repeat(level * opts.tabSize);
}

function isBrace(t: Token, ch: "{" | "}"): boolean {
	return t.kind === TokenKind.Punct && t.text === ch;
}

export function formatCodeRegion(regionText: string, opts: FormatOptions): string {
	const eol = opts.eol;
	const tokens = tokenize(regionText);
	const source = toLines(tokens);
	const lines = opts.braceAllman ? splitElse(source) : source;
	// In @PRE, "<2,3>" is a range of elements and no comparison.
	const spaced = !/^@PRE$/i.test(tokens[0]?.text ?? "");
	const out: string[] = [];

	let depth = 0;
	let pendingBody = false; // previous line was a braceless control header

	for (const line of lines) {
		const nt = line.nonTrivial;

		// Blank line: emit empty, keep any pending-body state.
		if (nt.length === 0) {
			out.push("");
			continue;
		}

		// Count leading '}' so a line that starts by closing blocks dedents.
		let lead = 0;
		while (lead < nt.length && isBrace(nt[lead], "}")) lead++;
		const base = Math.max(0, depth - lead);

		// A braceless control body indents one extra level, unless the body is
		// itself a brace block (the '{' already carries the indent via depth).
		let extra = 0;
		if (pendingBody) {
			extra = isBrace(nt[0], "{") ? 0 : 1;
			pendingBody = false;
		}
		const level = base + extra;

		// Emit, splitting a trailing '{' onto its own line (Allman).
		const text = spaced ? spaceCodeLine(line.tokens) : line.tokens.map((t) => t.text).join("");
		const content = text.replace(/^[ \t]+/, "").replace(/[ \t]+$/, "");
		const last = nt[nt.length - 1];
		if (opts.braceAllman && isBrace(last, "{") && nt.length > 1 && content.endsWith("{")) {
			const head = content.slice(0, -1).replace(/[ \t]+$/, "");
			out.push(indentString(level, opts) + head);
			out.push(indentString(level, opts) + "{");
		} else {
			out.push(indentString(level, opts) + content);
		}

		// Update brace depth over the whole line.
		for (const t of nt) {
			if (isBrace(t, "{")) depth++;
			else if (isBrace(t, "}")) depth = Math.max(0, depth - 1);
		}

		// Decide whether this line is a braceless control header awaiting a body
		// on the following line: starts with if/else/while/for, opens no brace, and
		// isn't an inline single statement (doesn't end in ';').
		const first = nt[0];
		const opensBrace = nt.some((t) => isBrace(t, "{"));
		const endsSemi = last.kind === TokenKind.Punct && last.text === ";";
		const firstIsControl = first.kind === TokenKind.Word && CONTROL.has(first.text);
		if (firstIsControl && !opensBrace && !endsSemi) pendingBody = true;
	}

	return out.join(eol);
}
