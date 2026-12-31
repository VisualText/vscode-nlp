// Pure semantic-token classification for NLP++.
//
// PURE MODULE: no 'vscode' import. Layers meaning-based coloring on top of the
// TextMate grammar: an identifier is colored by WHAT it is (built-in function,
// user function, KB concept, rule, node accessor) rather than by lexical shape.
// Classification needs the workspace symbol sets, which the VSCode adapter
// supplies, so this stays testable with plain data.

import { tokenize } from "../format/tokenizer";
import { Token, TokenKind } from "../format/types";
import { allMatches } from "./dotVariable";

// Maps to a SemanticTokensLegend on the adapter side.
export type SemType = "function" | "method" | "class" | "type" | "macro";

export interface SemToken {
	start: number;
	length: number;
	type: SemType;
}

export interface SymbolSets {
	letters: Set<string>;   // node accessors N/S/X/G/L (case-sensitive) -> macro
	userFuncs: Set<string>; // @DECL functions -> method
	concepts: Set<string>;  // .kbb concepts -> class
	rules: Set<string>;     // rule names -> type
	builtins: Set<string>;  // lowercased built-in names -> function
}

// Dot notation, L.con, N2.pos and N2 alone: the letter colors like the L of
// L("con"). The number is left for the grammar, like the 2 of N("pos",2).
// Operators clump with it when there is no space, as in "!L.con".
const DOT_VARIABLE = /(?<![\w$.:\\])(?:([GLNSX])(?:(?<=[NX])\d+)?\.(?=[A-Za-z_$]|$)|([NX])\d+(?![\w$.]))/g;

const IDENT = /^_?[A-Za-z][\w]*$/;

// Classify each identifier Word token. Precedence: node accessor, then
// user-declared symbols (a user name shadows a same-named built-in), then
// built-ins. Unknown identifiers are left for the TextMate grammar.
export function classifyTokens(src: string, sets: SymbolSets): SemToken[] {
	const out: SemToken[] = [];
	const tokens = tokenize(src);
	let inRules = false; // where N2 is text to match, not a variable
	const addLetters = (t: Token, calls: boolean) => {
		for (const m of allMatches(DOT_VARIABLE, t.text)) {
			const bare = m[2] !== undefined;
			// N2(1) is a function call.
			if (bare && (inRules || (calls && m.index + m[0].length === t.text.length))) continue;
			if (sets.letters.has(m[1] ?? m[2])) out.push({ start: t.start + m.index, length: 1, type: "macro" });
		}
	};
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.kind === TokenKind.Directive) inRules = /^@RULES$/i.test(t.text);
		if (t.kind !== TokenKind.Word) continue;
		const next = tokens[i + 1]?.kind === TokenKind.Whitespace ? tokens[i + 2] : tokens[i + 1];
		const calls = next?.text === "(";
		if (!IDENT.test(t.text)) {
			addLetters(t, calls);
			continue;
		}
		const w = t.text;
		let type: SemType | undefined;
		if (sets.letters.has(w)) type = "macro";
		else if (sets.userFuncs.has(w)) type = "method";
		else if (sets.concepts.has(w)) type = "class";
		else if (sets.rules.has(w)) type = "type";
		else if (sets.builtins.has(w.toLowerCase())) type = "function";
		if (type) out.push({ start: t.start, length: t.text.length, type });
		else addLetters(t, calls);
	}
	return out;
}
