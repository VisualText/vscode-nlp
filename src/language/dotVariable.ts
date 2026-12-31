// Variables in a line or a file: dot notation (engine 5.2.0), L.con, N2.pos,
// L."from value" and N2 alone, and the older L("con") and N("pos",2).
//
// PURE MODULE: no 'vscode' import.

import { tokenize } from "../format/tokenizer";
import { Token, TokenKind } from "../format/types";

export interface DotVariable {
	letter: string;
	num: string;    // "2" in N2.pos, "" without a number
	name: string;   // "pos" in N2.pos, "" for N2 alone
	start: number;
	end: number;
}

const VARIABLE = /(?<![\w$.:\\])(?:([GSL])|([NX])(\d*))\.([A-Za-z_$][\w$]*)|(?<![\w$.:\\])([NX])(\d+)(?![\w$.])/g;
const BEFORE_QUOTE = /(?<![\w$.:\\])(?:([GSL])|([NX])(\d*))\.$/;

// matchAll, which the ES2019 library of the server build does not have.
export function allMatches(re: RegExp, text: string): RegExpExecArray[] {
	const out: RegExpExecArray[] = [];
	re.lastIndex = 0;
	for (let m = re.exec(text); m; m = re.exec(text)) out.push(m);
	return out;
}

function dotVariables(tokens: Token[]): DotVariable[] {
	const out: DotVariable[] = [];
	tokens.forEach((t, i) => {
		if (t.kind !== TokenKind.Word) return;
		const next = tokens[i + 1];
		for (const m of allMatches(VARIABLE, t.text)) {
			const end = m.index + m[0].length;
			// N2(1) is a function call.
			if (m[5] && end === t.text.length && next?.text === "(") continue;
			out.push({ letter: m[1] ?? m[2] ?? m[5], num: m[3] ?? m[6] ?? "", name: m[4] ?? "", start: t.start + m.index, end: t.start + end });
		}
		const q = BEFORE_QUOTE.exec(t.text);
		if (q && next?.kind === TokenKind.String)
			out.push({ letter: q[1] ?? q[2], num: q[3] ?? "", name: next.text.replace(/^"|"$/g, ""), start: t.start + q.index, end: next.end });
	});
	return out;
}

// The dot variable at a column of a line, or undefined. Not one in a string or a
// comment.
export function dotVariableAt(line: string, column: number): DotVariable | undefined {
	return dotVariables(tokenize(line)).find((v) => column >= v.start && column <= v.end);
}

export interface TypedVariable {
	letter: string;
	typed: string; // what is there of the name
}

// The dot variable being typed at the end of this text: "x = L.co", "N2.".
export function typedVariable(linePrefix: string): TypedVariable | undefined {
	const tokens = tokenize(linePrefix);
	const last = tokens[tokens.length - 1];
	if (last?.kind !== TokenKind.Word) return undefined;
	const m = /(?<![\w$.:\\])(?:([GSL])|([NX])\d*)\.((?:[A-Za-z_$][\w$]*)?)$/.exec(last.text);
	return m ? { letter: m[1] ?? m[2], typed: m[3] } : undefined;
}

// N, S and X all read and set variables of parse tree nodes: what one rule sets
// as S.pos, a later one reads as N1.pos.
const NODE_LETTERS = "NSX";

// The names used with this letter in a file, in either notation, sorted.
// `skip` is an offset whose variable does not count: the one being typed.
export function variableNames(src: string, letter: string, skip = -1): string[] {
	const same = (l: string) => l === letter || (NODE_LETTERS.includes(l) && NODE_LETTERS.includes(letter));
	const names = new Set<string>();
	const tokens = tokenize(src);
	for (const v of dotVariables(tokens))
		if (v.name && same(v.letter) && !(skip >= v.start && skip <= v.end)) names.add(v.name);
	const code = tokens.filter((t) => t.kind !== TokenKind.Whitespace);
	for (let i = 0; i + 2 < code.length; i++) {
		const m = /(?:^|[^\w$.:\\])([GNSXL])$/.exec(code[i].kind === TokenKind.Word ? code[i].text : "");
		if (m && same(m[1]) && code[i + 1].text === "(" && /^".+"$/.test(code[i + 2].text))
			names.add(code[i + 2].text.slice(1, -1));
	}
	return [...names].sort();
}
