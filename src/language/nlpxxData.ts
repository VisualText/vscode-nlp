// Static language data for NLP++ (built-in functions, keywords, region markers).
//
// PURE MODULE: must not import 'vscode' -- it feeds both the pure analysis layers
// (diagnostics/symbols) and the thin VSCode providers. The built-in lists are
// transcribed from grammars/syntaxes/nlp.tmLanguage.json so hover/completion/diagnostics
// agree with what the colorizer already recognizes. Keep this in sync with the
// grammar when either changes.

// Region-introducing directives. "@" or "@@" prefix, matched at line start.
export const REGION_MARKERS: Record<string, string> = {
	DECL: "Function & variable declarations for this pass.",
	CODE: "Imperative NLP++ code run once for the pass.",
	PRE: "Code run before the pass rules are applied.",
	POST: "Code run after the pass rules are applied.",
	POSTCODE: "Code run once after the pass has matched its rules (skipped when @CODE exits the pass). In zone mode it runs once per zone.",
	CHECK: "Post-match check code that can fail a rule.",
	RULES: "Pattern rules matched against the parse tree.",
	MULTI: "Rules where every match fires (multi-pass).",
	SELECT: "Rules where the best/longest match is selected.",
	RECURSE: "Rules applied recursively over the region.",
	NODES: "Node list declaration.",
	PATH: "Context @PATH constraint for the rules below.",
	GROUP: "Grouping directive.",
};

// Control-flow / statement keywords (grammar: keyword.other.nlp).
export const KEYWORDS = [
	"break", "cap", "continue", "cout", "else", "for", "gp", "group", "if", "inc",
	"return", "while",
];

// Rule-element modifiers inside @RULES (grammar: entity.other.attribute-name.nlp).
export const RULE_KEYWORDS = [
	"allreadings", "attr", "attrs", "base", "da", "deacc", "deaccent",
	"except", "excepts", "fail", "fails", "gp", "group", "layer", "layers",
	"look", "lookahead", "match", "matches", "max", "min", "nest", "o",
	"one", "opt", "option", "optional", "pass", "passes", "plus", "reading",
	"recurse", "ren", "rename", "s", "singlet", "star", "t", "tree", "trig",
	"trigger", "unsealed",
];

// Node-accessor letter functions (grammar: entity.name.function.letter.nlp).
export const LETTER_FUNCTIONS: Record<string, string> = {
	N: '`N2.pos`, or `N("pos",2)` — a variable of the node that rule element 2 matched. `N2` alone is the node itself.',
	S: '`S.pos`, or `S("pos")` — a variable of the node that the rule makes (the suggested node).',
	X: '`X.pos`, or `X("pos")` — a variable of the context node, the one that `@NODES` or `@PATH` selects.',
	G: '`G.con`, or `G("con")` — a global variable, for all the passes.',
	L: '`L.con`, or `L("con")` — a local variable.',
};

// Built-in functions (grammar: entity.name.function.nlp). Transcribed verbatim.
export const BUILTIN_FUNCTIONS: string[] = [
	"abs", "addarg", "addattr", "addcnode", "addconcept", "addconval", "addnode",
	"addnumval", "addstmt", "addstrs", "addstrval", "addsval", "addword",
	"adoptconcepts", "allreadings", "arraylength", "arrayreverse", "arrayslice",
	"arraysort", "arrayunique", "attrchange", "attrexists", "attrname", "attrtype",
	"attrvals", "attrwithval", "batchstart", "callanalyzer", "callconcept", "cap",
	"cbuf", "ceiling", "closefile", "conceptname", "conceptpath", "conval", "cout",
	"coutreset", "dballocstmt", "dbbindcol", "dbclose", "dbexec", "dbexecstmt",
	"dbfetch", "dbfreestmt", "dbopen", "deaccent", "debug", "dejunk", "deletefile",
	"dictfindword", "dictfirst", "dictgetword", "dictnext", "dictphraselookup",
	"direxists", "dirlist", "down", "dropreadings", "else", "eltnode", "excise",
	"exitpass", "exittopopup", "factorial", "fail", "fileexists", "fileout",
	"filesize", "findana", "findattr", "findattrs", "findconcept",
	"findhierconcept", "findnode", "findphrase", "findreading", "findroot",
	"findvals", "findwordpath", "firstnode", "floor", "flt", "fltval",
	"fncallstart", "fprintgvar", "fprintnvar", "fprintxvar", "fprintvar", "gdump",
	"getconcept", "getconval", "getfltval", "getnumval", "getpopupdata",
	"getstrval", "getsval", "ginc", "gp", "group", "gtolower", "guniq", "hitconf",
	"if", "inc", "inflect", "inflections", "inheritval",
	"inputrange", "inputrangetofile", "interactive",
	"isarray", "iscon", "isfloat", "isnum", "ispn", "isstr", "jsonparse",
	"jsonwrite", "kbdumptree", "keepreadings", "lasteltnode", "lastnode", "length",
	"lengthr", "levenshtein", "lextagger", "listadd", "listnode", "LJ", "lj",
	"loaddict", "loadkbb", "log", "logten", "lookup", "lowercase", "makeconcept",
	"makeliteral", "makeparentconcept", "makephrase", "makestmt", "merge",
	"merger", "mkdir", "mod", "morph", "movecleft", "moveconcept", "movecright",
	"movesem", "ndump", "next", "nextattr", "nextval", "ninc", "nodeconcept",
	"nodeowner", "noop", "num", "numrange", "numval", "openfile", "or",
	"pathconcept", "percentstr", "permuten", "phraselength", "phraseraw",
	"phrasetext", "pncopyvars", "pndown", "pninsert", "pnmakevar", "pnmove",
	"pnname", "pnnext", "pnprev", "pnpush", "pnpushval", "pnremoveval",
	"pnreplaceval", "pnroot", "pnrpushval", "pnsetfired", "pnsingletdown",
	"pntype", "pnup", "pnvar", "pnvarnames", "pnvartype", "pow", "pranchor",
	"prchild", "preaction", "printvar", "pndeletechilds", "pnrename", "prev",
	"print", "printr", "prlit", "prrange", "prtree", "prunephrases", "prxtree",
	"push", "randomint", "readfile", "reading", "readings", "readlines", "refind",
	"regexp", "regexpi", "rematch", "renameattr", "renamechild", "renameconcept",
	"renamenode", "replaceval", "resolveurl", "resubst", "return", "returnstmt",
	"rfaaction", "rfaactions", "rfaarg", "rfaargtolist", "rfacode", "rfaelement",
	"rfaelt", "rfaexpr", "rfalist", "rfalitelt", "rfalittoaction", "rfalittopair",
	"rfaname", "rfanodes", "rfanonlit", "rfanonlitelt", "rfanum", "rfaop",
	"rfapair", "rfapairs", "rfapostunary", "rfapres", "rfarange", "rfarecurse",
	"rfarecurses", "rfaregion", "rfaregions", "rfarule", "rfarulelts",
	"rfarulemark", "rfarules", "rfarulesfile", "rfaselect", "rfastr", "rfasugg",
	"rfaunary", "rfavar", "rfbarg", "rfbdecl", "rfbdecls", "rightjustifynum",
	"rmattr", "rmattrs", "rmattrval", "rmchars", "rmchild", "rmchildren",
	"rmconcept", "rmcphrase", "rmnode", "rmphrase", "rmval", "rmvals", "rmword",
	"round", "sdump", "setbase", "setlookahead", "setunsealed", "single",
	"singler", "singlex", "singlezap", "sortattrs", "sortconsbyattr", "sortchilds",
	"sorthier", "sortphrase", "sortvals", "spellcandidates", "spellcorrect",
	"spellword", "splice", "split", "sqlstr", "sqrt", "startout", "stem",
	"stopout", "str", "strchar", "strchr", "strchrcount", "strclean",
	"strcontains", "strcontainsnocase", "strendswith", "strequal",
	"strequalnocase", "strescape", "strhaspunct", "strindexof", "striscaps",
	"strjoin", "strlastindexof", "strunescape", "strgreaterthan", "strisalpha",
	"strisdigit", "strislower", "strisupper", "strlength", "strlessthan",
	"strnotequal", "strnotequalnocase", "strpiece", "strrchr", "strspellcandidate",
	"strspellcompare", "strstartswith", "strsubst", "strtolower", "strtotitle",
	"strtoupper", "strtrim", "struniquechars", "strval", "strwrap", "succeed",
	"suffix", "system", "take", "today", "topdir", "truncate", "unknown",
	"unpackdirs", "up", "uppercase", "urlbase", "urltofile", "var", "vareq",
	"varfn", "varfnarray", "vargt", "varinlist", "varlt", "varne", "varstrs",
	"varz", "wninit", "wnsensestoconcept", "wnhypnymstoconcept", "while",
	"whilestmt", "wordindex", "wordpath", "writekb", "xaddlen", "xaddnvar",
	"xdump", "xinc", "xmlstr", "xrename",
];

export const BUILTIN_SET = new Set(BUILTIN_FUNCTIONS.map((f) => f.toLowerCase()));
export const KEYWORD_SET = new Set(KEYWORDS.map((k) => k.toLowerCase()));
