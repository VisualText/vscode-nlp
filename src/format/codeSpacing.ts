// Spacing inside a line of NLP++ code (pure).
//
// Puts a space on both sides of assignments, comparisons, && and ||, and <<,
// and one between if/while/for and its parenthesis. It only ever ADDS spaces:
// an author's own alignment stays. Arithmetic (L.level+1, 1e-5, -1) and commas
// are left alone. A run of operator characters that it does not know is left as
// it is, so that no two characters that belong together are separated.

import { Token, TokenKind } from "./types";

// A run of operator characters: perhaps a ++ or -- that belongs to what is
// before it, the operator, and perhaps the sign or ! of what comes after it.
const RUN = /[=<>!&|+\-*/%]+/g;
const OPERATOR = /^(\+\+|--)?(<<|>>|<>|==|!=|<=|>=|&&|\|\||[+\-*/%]=|=|<|>)(!+|-|\+)?$/;
const SPACED_KEYWORD = new Set(["if", "while", "for"]);

interface Atom {
	text: string;
	op?: boolean;
	comment?: boolean;
}

function splitWord(text: string): Atom[] {
	if (text.includes("\\")) return [{ text }]; // an escaped character
	const out: Atom[] = [];
	let from = 0;
	RUN.lastIndex = 0;
	for (let m = RUN.exec(text); m; m = RUN.exec(text)) {
		const parts = OPERATOR.exec(m[0]);
		if (!parts) continue;
		const start = m.index + (parts[1] ?? "").length;
		if (start > from) out.push({ text: text.slice(from, start) });
		out.push({ text: parts[2], op: true });
		from = start + parts[2].length;
	}
	if (from < text.length) out.push({ text: text.slice(from) });
	return out;
}

const isSpace = (a: Atom | undefined) => a !== undefined && /^[ \t]*$/.test(a.text);

// The line with its spacing fixed. `tokens` are all tokens of the line.
export function spaceCodeLine(tokens: Token[]): string {
	const atoms: Atom[] = [];
	for (const t of tokens) {
		if (t.kind === TokenKind.Word) atoms.push(...splitWord(t.text));
		else atoms.push({ text: t.text, comment: t.kind === TokenKind.LineComment });
	}

	const out: string[] = [];
	let added = 0;
	atoms.forEach((a, i) => {
		const prev = atoms[i - 1];
		if (prev && !isSpace(prev) && !isSpace(a)
			&& (a.op || prev.op || (SPACED_KEYWORD.has(prev.text) && a.text === "("))) {
			out.push(" ");
			added++;
		}
		// Keep a comment in its column, as far as there is room.
		if (a.comment && added && i > 1 && /^ {2,}$/.test(prev.text)) {
			const gap = out.length - 1;
			out[gap] = " ".repeat(Math.max(1, prev.text.length - added));
		}
		out.push(a.text);
	});
	return out.join("");
}
