import * as vscode from 'vscode';

// Replaces a range with exactly this text. Do not use editor.insertSnippet for
// that: a snippet turns "\$" into "$", "\}" into "}" and "\\" into "\", which in
// a rule means that the analyzer no longer builds.
export function replaceText(editor: vscode.TextEditor, range: vscode.Range, text: string): Thenable<boolean> {
	return editor.edit(edit => edit.replace(range, text));
}
