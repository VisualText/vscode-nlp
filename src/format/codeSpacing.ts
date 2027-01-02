// Spacing inside a line of NLP++ code (pure).
//
// Puts exactly one space on both sides of a binary operator, and between
// if/while/for and the parenthesis; any other run of spaces becomes one space.
// The indentation and the gap before a comment at the end of the line are not
// touched here, except that the gap absorbs the change so that the comment keeps
// its column. A sign or a ! stays with what it belongs to (-1, !L.x), as do ++
// and --. Commas are left alone.

import { Token, TokenKind } from "./types";

// Longest first: "%%" is the confidence operator, and "% %" does not build.
const OPERATORS = ["%%=", "%%", "<<", ">>", "<>", "==", "!=", "<=", ">=", "&&", "||", "+=", "-=", "*=", "/=", "%=", "++", "--",
	"=", "<", ">", "+", "-", "*", "/", "%", "!", "&", "|"];
// Of these, the ones that never stand between two values.
const TIGHT = new Set(["++", "--", "!", "&", "|"]);
const RUN = /[=<>!&|+\-*/%]+/g;
const SPACED_KEYWORD = new Set(["if", "while", "for"]);
// After these comes a new value, so that "return -1" has a sign.
const NO_VALUE = new Set(["if", "else", "while", "for", "return", "and", "or", "not", "in"]);

enum Kind { Space, Value, Operator, Tight, Open, Close, Comment }
interface Atom {
	kind: Kind;
	text: string;
}

function splitOperators(run: string): string[] {
	const out: string[] = [];
	for (let i = 0; i < run.length;) {
		const op = OPERATORS.find((o) => run.startsWith(o, i))!;
		out.push(op);
		i += op.length;
	}
	return out;
}

function splitWord(word: string): Atom[] {
	// An escaped character, or no operator that we know: leave it.
	if (word.includes("\\") || /=[<>]|===|!==/.test(word)) return [{ kind: Kind.Value, text: word }];
	const out: Atom[] = [];
	let from = 0;
	RUN.lastIndex = 0;
	for (let m = RUN.exec(word); m; m = RUN.exec(word)) {
		const before = word.slice(from, m.index);
		// The exponent of a number: 1e-5.
		if (/^[+-]$/.test(m[0]) && /^(\d+\.?\d*|\.\d+)e$/i.test(before) && /\d/.test(word[RUN.lastIndex] ?? "")) continue;
		if (before) out.push({ kind: Kind.Value, text: before });
		for (const op of splitOperators(m[0])) out.push({ kind: TIGHT.has(op) ? Kind.Tight : Kind.Operator, text: op });
		from = RUN.lastIndex;
	}
	if (from < word.length) out.push({ kind: Kind.Value, text: word.slice(from) });
	return out;
}

function atomsOf(tokens: Token[]): Atom[] {
	return tokens.flatMap((t): Atom[] => {
		switch (t.kind) {
			case TokenKind.Word: return splitWord(t.text);
			case TokenKind.Whitespace: return [{ kind: Kind.Space, text: t.text }];
			case TokenKind.LineComment:
			case TokenKind.BlockComment: return [{ kind: Kind.Comment, text: t.text }];
			case TokenKind.String: return [{ kind: Kind.Value, text: t.text }];
			case TokenKind.Punct: return [{ kind: /[)\]]/.test(t.text) ? Kind.Close : Kind.Open, text: t.text }];
			default: return [{ kind: Kind.Value, text: t.text }];
		}
	});
}

// A + or - with no value before it is a sign.
function markSigns(atoms: Atom[]): void {
	let value = false;
	for (const [i, a] of atoms.entries()) {
		switch (a.kind) {
			case Kind.Space:
			case Kind.Comment: break;
			case Kind.Value: value = !NO_VALUE.has(a.text); break;
			case Kind.Close: value = true; break;
			case Kind.Open: value = false; break;
			case Kind.Tight: if (a.text !== "++" && a.text !== "--") value = false; break;
			case Kind.Operator:
				// At the start of a line, "+" before a string goes on with the line above.
				if (!value && /^[+-]$/.test(a.text) && !/^"/.test(atoms[i + 1]?.text ?? "")) a.kind = Kind.Tight;
				value = false;
		}
	}
}

// The line with its spacing fixed. `tokens` are all tokens of the line.
export function spaceCodeLine(tokens: Token[]): string {
	const all = atomsOf(tokens);
	markSigns(all);
	const first = all.findIndex((a) => a.kind !== Kind.Space);
	if (first < 0) return all.map((a) => a.text).join("");

	let out = all.slice(0, first).map((a) => a.text).join("");
	let was = out.length; // where we are in the original line
	for (let i = first; i < all.length; i++) {
		const a = all[i];
		const next = all[i + 1];
		const last = i + 1 === all.length;
		if (a.kind !== Kind.Space) {
			out += a.text;
			was += a.text.length;
			const spaced = a.kind === Kind.Operator || next?.kind === Kind.Operator
				|| (a.kind === Kind.Value && SPACED_KEYWORD.has(a.text) && next?.text === "(");
			if (spaced && next && next.kind !== Kind.Space && next.kind !== Kind.Comment) out += " ";
			continue;
		}
		if (last) out += a.text;
		else if (next.kind !== Kind.Comment) out += " ";
		// Keep a comment in its column, as far as there is room.
		else out += /^ {2,}$/.test(a.text) ? " ".repeat(Math.max(1, was + a.text.length - out.length)) : a.text;
		was += a.text.length;
	}
	return out;
}
