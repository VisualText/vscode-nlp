// Convert NLP++ variables from L("con") to dot notation, L.con (pure).
//
// The Python package has its own version of this (nlpplus_command/convert.py in
// VisualText/py-package-nlpengine). Both must pass dotVariablesCases.json.
//
//   L("con")            -> L.con
//   N("pos",2)          -> N2.pos
//   N(2)                -> N2
//   L("from value")     -> L."from value"
//
// Needs NLP++ engine DOT_VARIABLES_ENGINE or later; engines before it report the
// result as a syntax error. Both notations name the same variable, so the names
// themselves are never changed, and a file may mix the two.
//
// Only code regions are touched, and never the inside of a string or a comment.
// Anything that isn't plainly one of the forms above is left as it was.
//
// The source may be the file's bytes read as latin1: everything this looks for is
// ASCII, and a name with any other character is kept in quotes. That way a file
// in any encoding is written back byte for byte, apart from the conversions.

import { RegionKind, Token, TokenKind } from "./types";
import { splitRegions } from "./regions";
import { tokenize } from "./tokenizer";

export const DOT_VARIABLES_ENGINE = "5.2.0";

export interface DotConversion {
	text: string;
	converted: number;
	// Variables left alone, as offsets into the original source.
	skipped: { start: number; text: string }[];
}

// Names that can be written without quotes. The engine also takes letters
// outside ASCII; quoting those is just as valid.
const BARE_NAME = /^\$?[A-Za-z_][A-Za-z0-9_]*$/;
// Operators clump with the letter when there is no space: "!L", "<<G".
const VAR_LETTER = /(?:^|[^\w$.:\\\u0080-\uffff])([GLNSX])$/;
// A closing paren directly followed by one of these must stay.
const GLUES = /[\w$.\u0080-\uffff]/;

function isPunct(t: Token | undefined, ch: string): boolean {
	return !!t && t.kind === TokenKind.Punct && t.text === ch;
}

function convertVariable(letter: string, args: Token[]): string | undefined {
	const [first, comma, second] = args;
	const takesNumber = letter === "N" || letter === "X";
	const isNumber = (t: Token) => t.kind === TokenKind.Word && /^\d+$/.test(t.text);
	if (args.length === 1 && isNumber(first)) return takesNumber ? letter + first.text : undefined;
	if (!first || first.kind !== TokenKind.String || !/^".*"$/.test(first.text)) return undefined;
	let num = "";
	if (args.length === 3 && isPunct(comma, ",") && isNumber(second) && takesNumber) num = second.text;
	else if (args.length !== 1) return undefined;
	const name = first.text.slice(1, -1);
	return letter + num + "." + (BARE_NAME.test(name) ? name : first.text);
}

export function convertToDotVariables(src: string): DotConversion {
	const result: DotConversion = { text: "", converted: 0, skipped: [] };
	for (const region of splitRegions(src)) {
		if (region.kind !== RegionKind.Code) {
			result.text += region.text;
			continue;
		}
		const tokens = tokenize(region.text);
		for (let i = 0; i < tokens.length; i++) {
			const t = tokens[i];
			const m = t.kind === TokenKind.Word ? VAR_LETTER.exec(t.text) : null;
			let open = i + 1;
			while (m && tokens[open]?.kind === TokenKind.Whitespace) open++;
			if (!m || !isPunct(tokens[open], "(")) {
				result.text += t.text;
				continue;
			}
			// Collect the arguments. Only whitespace may be dropped between them.
			const args: Token[] = [];
			let close = open + 1;
			for (; close < tokens.length && !isPunct(tokens[close], ")") && args.length < 4; close++)
				if (tokens[close].kind !== TokenKind.Whitespace) args.push(tokens[close]);
			const next = tokens[close + 1]?.text ?? "";
			const dotted = isPunct(tokens[close], ")") && !GLUES.test(next.charAt(0))
				? convertVariable(m[1], args) : undefined;
			if (dotted === undefined) {
				result.text += t.text;
				// N() and S() are nodes, with nothing to convert.
				if (args.length) {
					const start = region.start + t.end - 1;
					const eol = src.slice(start).search(/[\r\n]/);
					result.skipped.push({ start, text: src.slice(start, eol < 0 ? undefined : start + eol).slice(0, 60) });
				}
				continue;
			}
			result.text += t.text.slice(0, -1) + dotted;
			result.converted++;
			i = close;
		}
	}
	return result;
}
