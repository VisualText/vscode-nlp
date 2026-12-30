import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { visualText } from './visualText';
import { dirfuncs } from './dirfuncs';
import { textView } from './textView';
import { fileOpRefresh, fileOperation } from './fileOps';
import { SequenceFile } from './sequence';
import { TextFile } from './textFile';
import { anaSubDir } from './analyzer';
import { NLPCompile } from './compile';
import { regressionRunner } from './regression';
import { checkAnalyzers, convertAnalyzers, count, findAnalyzers, hasWork, isReady, pinLines, report, staysAsIs } from './format/convertJob';
import { engineProblem, findOldPins, openEngine, projectOf } from './format/engineCheck';

export enum analyzerItemType { ANALYZER, FOLDER, NLP, SEQUENCE, ECL, MANIFEST, FILE, README }

interface AnalyzerItem {
	uri: vscode.Uri;
	type: analyzerItemType;
	hasLogs: boolean;
	hasPats: boolean;
	hasReadme: boolean;
	moveUp: boolean;
	moveDown: boolean;
}

export class AnalyzerTreeDataProvider implements vscode.TreeDataProvider<AnalyzerItem> {

	private _onDidChangeTreeData: vscode.EventEmitter<AnalyzerItem | undefined | null | void> = new vscode.EventEmitter<AnalyzerItem | undefined | null | void>();
	readonly onDidChangeTreeData: vscode.Event<AnalyzerItem | undefined | null | void> = this._onDidChangeTreeData.event;

	refresh(): void {
		this._onDidChangeTreeData.fire();
	}

	constructor() { }

	async getChildren(analyzerItem?: AnalyzerItem): Promise<AnalyzerItem[]> {
		visualText.getAnalyzers(false);
		if (analyzerItem) {
			return this.getKeepers(analyzerItem.uri);
		}
		if (visualText.hasWorkspaceFolder() && visualText.hasAnalyzers()) {
			return this.getKeepers(visualText.getWorkspaceFolder());
		}
		return [];
	}

	getMovement(analyzerItem: AnalyzerItem) {
		analyzerItem.moveDown = false;
		analyzerItem.moveUp = false;
		const itemPath = analyzerItem.uri.fsPath;
		const parent = path.dirname(itemPath);
		const anaDir = visualText.getAnalyzerDir().fsPath;
		if (parent != anaDir) {
			analyzerItem.moveUp = true;
		}
		if (analyzerItem.type == analyzerItemType.FOLDER) {
			if (dirfuncs.parentHasOtherDirs(analyzerItem.uri)) {
				analyzerItem.moveDown = true;
			}
		} else if (dirfuncs.parentHasOtherDirs(vscode.Uri.file(itemPath))) {
			analyzerItem.moveDown = true;
		}
	}

	getTreeItem(analyzerItem: AnalyzerItem): vscode.TreeItem {
		const treeItem = new vscode.TreeItem(analyzerItem.uri, visualText.isAnalyzerDirectory(analyzerItem.uri) ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed);
		this.getMovement(analyzerItem);
		let conVal = analyzerItem.moveDown ? 'moveDown' : '';
		if (analyzerItem.moveUp)
			conVal = conVal + 'moveUp';
		if (analyzerItem.hasReadme)
			conVal = conVal + 'readMe';

		const icon = this.fileIconFromType(analyzerItem.type);
		treeItem.iconPath = {
			light: vscode.Uri.file(path.join(__filename, '..', '..', 'resources', 'light', icon)),
			dark: vscode.Uri.file(path.join(__filename, '..', '..', 'resources', 'dark', icon))
		}

		if (analyzerItem.type === analyzerItemType.ANALYZER) {
			treeItem.command = { command: 'analyzerView.openAnalyzer', title: "Open Analyzer", arguments: [analyzerItem] };
			const hasLogs = treeItem.contextValue = analyzerItem.hasLogs ? 'hasLogs' : '';
			treeItem.contextValue = conVal + hasLogs + 'isAnalyzer';
			treeItem.tooltip = analyzerItem.uri.fsPath;

		} else if (analyzerItem.type === analyzerItemType.FOLDER) {
			treeItem.contextValue = conVal + 'isFolder';
			treeItem.tooltip = analyzerItem.uri.fsPath;
			treeItem.command = { command: 'analyzerView.openAnalyzer', title: "Open Analyzer", arguments: [analyzerItem] };

		} else if (analyzerItem.type === analyzerItemType.NLP) {
			treeItem.tooltip = analyzerItem.uri.fsPath;
			treeItem.collapsibleState = 0;
			treeItem.command = { command: 'analyzerView.openFile', title: "Open File", arguments: [analyzerItem] };

		} else {
			if (analyzerItem.uri.fsPath.endsWith('.ecl'))
				conVal = conVal + 'isECL';
			else if (analyzerItem.uri.fsPath.endsWith('.md'))
				conVal = conVal + 'isReadMe';
			treeItem.contextValue = conVal + 'isFile';
			treeItem.tooltip = analyzerItem.uri.fsPath;
			treeItem.collapsibleState = 0;

			treeItem.command = { command: 'analyzerView.openFile', title: "Open File", arguments: [analyzerItem] };
		}
		//treeItem.label = treeItem.label + ' ' + treeItem.contextValue;
		return treeItem;
	}

	// The view shows analyzers and the folders that organize them: an entry survives
	// only if it is an analyzer, a folder with an analyzer somewhere beneath it, or an
	// empty folder — empty folders stay because that is what a user just made to move
	// analyzers into, and a view that hid it would look like the folder failed to be
	// created. Loose files (README.md, .ecl, stray .nlp) and folders that lead to
	// neither an analyzer nor an empty folder are dropped, so a workspace of mixed
	// content reads as a list of analyzers rather than a file browser. getTreeItem
	// keeps its file branches: the item types are still declared and the file
	// rendering is what the ECL/README commands expect if the tree is ever asked to
	// show files again.
	getKeepers(dir: vscode.Uri): AnalyzerItem[] {
		const keepers = Array();
		const entries = dirfuncs.getDirectoryTypes(dir);
		let type: analyzerItemType = analyzerItemType.ANALYZER;

		for (const entry of entries) {
			if (entry.type == vscode.FileType.Directory) {
				const isAnalyzer = visualText.isAnalyzerDirectory(entry.uri);
				if (!isAnalyzer && !dirfuncs.containsAnalyzerOrEmptyFolder(entry.uri))
					continue;
				type = isAnalyzer ? analyzerItemType.ANALYZER : analyzerItemType.FOLDER;
				const hasLogs = dirfuncs.analyzerHasLogFiles(entry.uri);
				const hasReadme = dirfuncs.hasFile(entry.uri, "README.md");
				keepers.push({ uri: entry.uri, type: type, hasLogs: hasLogs, hasPats: false, hasReadme: hasReadme, moveUp: false, moveDown: false });
			}
		}

		const hasAllLogs = dirfuncs.hasLogDirs(visualText.getWorkspaceFolder(), true);
		vscode.commands.executeCommand('setContext', 'analyzers.hasLogs', hasAllLogs);
		return keepers;
	}

	typeFromExtension(dir: vscode.Uri): analyzerItemType {
		let type = analyzerItemType.FILE;
		const dirPath = dir.fsPath;
		if (dirPath.endsWith('.nlp'))
			type = analyzerItemType.NLP;
		else if (dirPath.endsWith('.seq'))
			type = analyzerItemType.SEQUENCE;
		else if (dirPath.endsWith('.ecl'))
			type = analyzerItemType.ECL;
		else if (dirPath.endsWith('.manifest'))
			type = analyzerItemType.MANIFEST
		else if (dirPath.endsWith('.md'))
			type = analyzerItemType.README
		return type;
	}

	fileIconFromType(type: analyzerItemType): string {

		let icon = 'file.svg';
		if (type == analyzerItemType.ANALYZER) {
			icon = 'gear.svg';
		} else if (type == analyzerItemType.FOLDER) {
			icon = 'folder.svg';
		} else if (type == analyzerItemType.NLP) {
			icon = 'nlp.svg';
		} else if (type == analyzerItemType.SEQUENCE) {
			icon = 'seq-circle.svg';
		} else if (type == analyzerItemType.ECL) {
			icon = 'ecl.svg';
		} else if (type == analyzerItemType.MANIFEST) {
			icon = 'manifest.svg';
		} else if (type == analyzerItemType.README) {
			icon = 'readme.svg';
		}
		return icon;
	}
}

export let analyzerView: AnalyzerView;
export class AnalyzerView {

	public analyzerView: vscode.TreeView<AnalyzerItem>;
	public folderUri: vscode.Uri | undefined;
	public chosen: vscode.Uri | undefined;
	public converting: boolean;
	private sequenceFile = new SequenceFile;

	constructor(ctx: vscode.ExtensionContext) {
		const analyzerViewProvider = new AnalyzerTreeDataProvider();
		this.analyzerView = vscode.window.createTreeView('analyzerView', { treeDataProvider: analyzerViewProvider });
		ctx.subscriptions.push(this.analyzerView);
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.refreshAll', () => analyzerViewProvider.refresh()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.newAnalyzer', (resource) => this.newAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.openRecentAnalyzer', () => this.openRecentAnalyzer()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteAnalyzer', resource => this.deleteAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteFile', resource => this.deleteFile(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteFolder', resource => this.deleteFolder(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.loadExampleAnalyzers', _resource => this.loadExampleAnalyzers()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.openAnalyzer', resource => this.openAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteAnalyzerLogs', resource => this.deleteAnalyzerLogs(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteAllAnalyzerLogs', () => this.deleteAllAnalyzerLogs()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.updateTitle', resource => this.updateTitle(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.copyAnalyzer', resource => this.copyAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.dupeAnalyzer', resource => this.dupeAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.explore', resource => this.explore(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.newFolder', resource => this.newFolder(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.moveToFolder', resource => this.moveToFolder(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.moveUp', resource => this.moveUp(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.readMe', resource => this.readMe(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.createReadMe', resource => this.editReadMe(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.editReadMe', resource => this.editReadMe(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deleteReadMe', resource => this.deleteReadMe(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.moveDownFolder', resource => this.moveDownFolder(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.moveToParent', resource => this.moveToParent(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.renameAnalyzer', resource => this.renameAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.renameFile', resource => this.renameFile(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.renameFolder', resource => this.renameFolder(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.openFile', resource => this.openFile(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.importAnalyzers', resource => this.importAnalyzers(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.manifestGenerate', resource => this.manifestGenerate(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.newECLFile', resource => this.newECLFile(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.exploreAll', () => this.exploreAll()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.copyAll', () => this.copyAll()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.updateColorizer', () => this.updateColorizer()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.video', () => this.video()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.copyPath', () => this.copyPath()));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.compileAnalyzer', resource => this.compileAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.compileAnalyzerOnly', resource => this.compileAnalyzerOnly(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.deployCompiledAnalyzer', resource => this.deployCompiledAnalyzer(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.convertVariables', resource => this.convertVariables(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.convertAllVariables', () => this.convertVariables(undefined, visualText.getWorkspaceFolder().fsPath)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.runRegressionTest', resource => this.runRegressionTest(resource)));
		ctx.subscriptions.push(vscode.commands.registerCommand('analyzerView.blessRegression', resource => this.blessRegression(resource)));

		visualText.colorizeAnalyzer();
		this.folderUri = undefined;
		this.converting = false;
	}

	static attach(ctx: vscode.ExtensionContext) {
		if (!analyzerView) {
			analyzerView = new AnalyzerView(ctx);
		}
		return analyzerView;
	}

	copyPath() {
		const dir = visualText.getAnalyzerDir();
		vscode.env.clipboard.writeText(dir.fsPath);
	}

	checkForECLAnalyzersDir(): vscode.QuickPickItem[] {
		const items: vscode.QuickPickItem[] = visualText.analyzerList('analyzers');
		if (items.length == 0) {
			vscode.window.showWarningMessage('You must have an \'analyzers\' folder containing your NLP analyzers when using the ECL Plugin in order to create an ECL Manifest file.');
			return [];
		}
		return items;
	}

	newECLFile(_analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder() && this.checkForECLAnalyzersDir().length > 0) {
			vscode.window.showInputBox({ value: 'filename', prompt: 'Enter ECL file name' }).then(newname => {
				if (newname) {
					const dirPath = visualText.getWorkspaceFolder().fsPath;
					// if (analyzerItem) {
					// 	if (dirfuncs.isDir(analyzerItem.uri.fsPath))
					// 		dirPath = analyzerItem.uri.fsPath;
					// 	else
					// 		dirPath = path.dirname(analyzerItem.uri.fsPath);
					// }
					this.createNewECLFile(dirPath, newname);
				}
			});
		}
	}

	createNewECLFile(dirPath: string, fileName: string): boolean {
		const items: vscode.QuickPickItem[] = [];
		const fromDir = path.join(visualText.getVisualTextDirectory('ecl'));

		if (dirfuncs.isDir(fromDir)) {
			const files = dirfuncs.getFiles(vscode.Uri.file(fromDir));
			const textFile = new TextFile();
			for (const file of files) {
				let firstLine = textFile.readFirstLine(file.fsPath).trim();
				firstLine = firstLine.replace("// ", "");
				items.push({ label: path.basename(file.fsPath), description: ' ' + firstLine });
			}
			vscode.window.showQuickPick(items, { title: 'Creating New ECL File', canPickMany: false, placeHolder: 'Choose ecl block' }).then(selection => {
				if (!selection) {
					return false;
				}
				const name = path.join(fromDir, selection.label);
				textFile.setFile(vscode.Uri.file(name));
				this.saveECLFile(dirPath, fileName, textFile.getText());
				return true;
			});
		} else {
			this.saveECLFile(dirPath, fileName, "a := 'Hello world!';\noutput(a);");
		}

		return false;
	}

	saveECLFile(dirPath: string, fileName: string, text: string) {
		let filePath = path.join(dirPath, fileName + '.ecl');
		if (path.extname(fileName))
			filePath = path.join(dirPath, fileName);
		dirfuncs.writeFile(filePath, text);
		vscode.commands.executeCommand('analyzerView.refreshAll');
		vscode.window.showTextDocument(vscode.Uri.file(filePath));
	}

	manifestGenerate(analyzerItem: AnalyzerItem) {
		const items: vscode.QuickPickItem[] = this.checkForECLAnalyzersDir();
		if (items.length == 0) {
			return;
		}
		const title = 'Generate HPCC Manifest File';
		const placeHolder = 'Choose Analyzers to Manifest';

		vscode.window.showQuickPick(items, { title, canPickMany: true, placeHolder: placeHolder }).then(selections => {
			if (!selections)
				return;

			const files: string[] = [];
			const start = visualText.getAnalyzerDir().fsPath.length;

			for (const selection of selections) {
				const analyzerPath = selection.description;
				if (analyzerPath) {
					const analyzerFiles = this.getAnalyzerManifestFiles(analyzerPath);
					for (const file of analyzerFiles) {
						files.push(this.cleanPath(file, start));
					}

					// KB FILES
					const kbPath = visualText.analyzer.constructDir(vscode.Uri.file(analyzerPath), anaSubDir.KB);
					const kbFiles = dirfuncs.getFiles(kbPath, ['.dict', '.kbb', '.kb']);
					for (const file of kbFiles) {
						files.push(this.cleanPath(file.fsPath, start));
					}

					// ENGINE DATA FILES
					// let datas = this.copyDataFolder();
					// for (let file of datas) {
					// 	files.push(this.cleanPath(file,start));
					// }
				}
			}

			// Write files to manifest
			const filepath = path.parse(analyzerItem.uri.fsPath);
			const manifestFile = this.getManifestFilePath(filepath.name);
			const mannie = fs.createWriteStream(manifestFile, { flags: 'w' });
			mannie.write('<Manifest>\n');
			for (const file of files) {
				mannie.write('    <Resource filename="' + file + '" />\n');
			}
			mannie.write('</Manifest>');
			mannie.close();

			vscode.commands.executeCommand('analyzerView.refreshAll');
			vscode.window.showTextDocument(vscode.Uri.file(manifestFile));
		});
	}

	cleanPath(file: string, start: number): string {
		let relative = file.substring(start);
		relative = relative.replace(new RegExp('\\\\', 'g'), '/');
		relative = relative.substring(1);
		return relative;
	}

	getManifestFilePath(elcFileName: string): string {
		return path.join(visualText.getAnalyzerDir().fsPath, elcFileName + '.manifest');
	}

	getAnalyzerManifestFiles(dir: string): string[] {
		const files: string[] = [];
		const specDir = path.join(dir, visualText.ANALYZER_SEQUENCE_FOLDER);
		this.sequenceFile.setSpecDir(specDir);
		this.sequenceFile.getPassFiles(specDir);
		files.push(path.join(specDir, visualText.ANALYZER_SEQUENCE_FILE));
		for (const item of this.sequenceFile.getPassItems()) {
			const p = item.uri.fsPath;
			if (p.length > 2 && fs.existsSync(p))
				files.push(item.uri.fsPath);
		}
		return files;
	}

	// No longer needed but leaving around JUST IN CASE
	copyDataFolder(): string[] {
		const files: string[] = [];
		const dataFolder = path.join(visualText.getAnalyzerDir().fsPath, 'data', 'rfb', visualText.ANALYZER_SEQUENCE_FOLDER);
		if (!fs.existsSync(dataFolder)) {
			const engineData = path.join(visualText.engineDirectory().fsPath, 'data', 'rfb', visualText.ANALYZER_SEQUENCE_FOLDER);
			visualText.fileOps.addFileOperation(vscode.Uri.file(engineData), vscode.Uri.file(dataFolder), [fileOpRefresh.ANALYZERS], fileOperation.COPY);
			visualText.fileOps.startFileOps();
		}
		const uris = dirfuncs.getFiles(vscode.Uri.file(dataFolder));

		for (const uri of uris) {
			files.push(uri.fsPath);
		}
		return files;
	}

	openFile(analyzerItem: AnalyzerItem): void {
		if (analyzerItem.type == analyzerItemType.README)
			vscode.commands.executeCommand("markdown.showPreview", analyzerItem.uri);
		else
			vscode.window.showTextDocument(analyzerItem.uri);
	}

	video() {
		const url = 'http://vscodeanaviewer.visualtext.org';
		vscode.commands.executeCommand('vscode.open', vscode.Uri.parse(url));
	}

	renameAnalyzer(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			vscode.window.showInputBox({ value: path.basename(analyzerItem.uri.fsPath), prompt: 'Enter new Analyzer name' }).then(newname => {
				if (newname) {
					if (path.extname(newname).length == 0)
						newname = newname + path.extname(analyzerItem.uri.fsPath);
					const newfile = vscode.Uri.file(path.join(path.dirname(analyzerItem.uri.fsPath), newname));
					visualText.fileOps.addFileOperation(analyzerItem.uri, newfile, [fileOpRefresh.ANALYZERS], fileOperation.RENAME);
					visualText.fileOps.startFileOps();
				}
			});
		}
	}

	renameFile(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			vscode.window.showInputBox({ value: path.basename(analyzerItem.uri.fsPath), prompt: 'Enter new file name' }).then(newname => {
				if (newname) {
					if (path.extname(newname).length == 0)
						newname = newname + path.extname(analyzerItem.uri.fsPath);
					const newfile = vscode.Uri.file(path.join(path.dirname(analyzerItem.uri.fsPath), newname));
					visualText.fileOps.addFileOperation(analyzerItem.uri, newfile, [fileOpRefresh.ANALYZERS], fileOperation.RENAME);
					visualText.fileOps.startFileOps();
				}
			});
		}
	}

	renameFolder(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			vscode.window.showInputBox({ value: path.basename(analyzerItem.uri.fsPath), prompt: 'Enter new folder name' }).then(newname => {
				if (newname) {
					const newfile = vscode.Uri.file(path.join(path.dirname(analyzerItem.uri.fsPath), newname));
					visualText.fileOps.addFileOperation(analyzerItem.uri, newfile, [fileOpRefresh.ANALYZERS], fileOperation.RENAME);
					visualText.fileOps.startFileOps();
				}
			});
		}
	}

	moveDownFolder(analyzerItem: AnalyzerItem) {
		this.openFolder(analyzerItem.uri);
	}

	moveToParent(analyzerItem: AnalyzerItem) {
		const parent = vscode.Uri.file(path.dirname(path.dirname(analyzerItem.uri.fsPath)));
		this.openFolder(parent);
	}

	openFolder(dir: vscode.Uri) {
		vscode.commands.executeCommand("vscode.openFolder", dir);
		vscode.commands.executeCommand('workbench.action.openPanel');
	}

	updateColorizer() {
		visualText.colorizeAnalyzer(true);
	}

	importAnalyzers(analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder()) {
			const seqFile = visualText.analyzer.seqFile;
			const options: vscode.OpenDialogOptions = {
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: true,
				openLabel: 'Import Analyzer(s)',
				defaultUri: seqFile.getSpecDirectory()
			};
			vscode.window.showOpenDialog(options).then(selections => {
				if (!selections) {
					return;
				}
				let analyzerDirExists = false;
				let analyzerPath = '';
				if (analyzerItem === undefined) {
					analyzerPath = visualText.analyzer.getAnalyzerDirectory().fsPath;
				} else {
					analyzerPath = analyzerItem.uri.fsPath;
					if (visualText.isAnalyzerDirectory(analyzerItem.uri))
						analyzerPath = path.dirname(analyzerPath);
				}

				for (const select of selections) {
					if (visualText.isAnalyzerDirectory(select)) {
						const dirname = path.basename(select.fsPath);
						visualText.fileOps.addFileOperation(select, vscode.Uri.file(path.join(analyzerPath, dirname)), [fileOpRefresh.ANALYZERS], fileOperation.COPY);
						analyzerDirExists = true;
					}
				}
				if (analyzerDirExists)
					visualText.fileOps.startFileOps();
				else
					vscode.window.showWarningMessage('No analyzers were selected');
			});
		}
	}

	newFolder(analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder()) {
			vscode.window.showInputBox({ value: 'dirname', prompt: 'Enter folder name' }).then(newdir => {
				if (newdir) {
					let dirPath = '';
					if (!analyzerItem) {
						dirPath = visualText.getAnalyzerDir().fsPath;
					} else if (analyzerItem.type == analyzerItemType.FOLDER) {
						dirPath = analyzerItem.uri.fsPath;
					} else {
						dirPath = path.dirname(analyzerItem.uri.fsPath);
					}

					dirfuncs.makeDir(path.join(dirPath, newdir));
					vscode.commands.executeCommand('analyzerView.refreshAll');
				}
			});
		}
	}

	moveToFolder(analyzerItem: AnalyzerItem) {
		if (this.folderUri) {
			const to = path.join(this.folderUri.fsPath, path.basename(analyzerItem.uri.fsPath));
			dirfuncs.rename(analyzerItem.uri.fsPath, to);
			vscode.commands.executeCommand('analyzerView.refreshAll');
		} else {
			vscode.window.showInformationMessage('No folder selected');
		}
	}

	deleteReadMe(analyzerItem: AnalyzerItem) {
		const readMe = vscode.Uri.file(path.join(analyzerItem.uri.fsPath, "README.md"));
		if (fs.existsSync(readMe.fsPath)) {
			const items: vscode.QuickPickItem[] = [];
			items.push({ label: 'Yes', description: 'Delete README.md?' });
			items.push({ label: 'No', description: 'Do not delete README.md' });

			vscode.window.showQuickPick(items, { title: 'README.md File', canPickMany: false, placeHolder: 'Choose Yes or No' }).then(selection => {
				if (!selection || selection.label == 'No')
					return;
				dirfuncs.delFile(readMe.fsPath);
				vscode.commands.executeCommand('analyzerView.refreshAll');
			});
		} else {
			vscode.window.showWarningMessage('README.md does not exist');
		}
	}

	editReadMe(analyzerItem: AnalyzerItem) {
		let dirPath = analyzerItem.uri.fsPath;
		if (!dirfuncs.isDir(dirPath)) {
			dirPath = path.dirname(analyzerItem.uri.fsPath);
		}
		const readMe = path.join(dirPath, "README.md");
		if (!fs.existsSync(readMe)) {
			const content = "# TITLE\n\nDescription here.";
			dirfuncs.writeFile(readMe, content);
		}
		vscode.window.showTextDocument(vscode.Uri.file(readMe));
		vscode.commands.executeCommand('analyzerView.refreshAll');
	}

	readMe(analyzerItem: AnalyzerItem) {
		const readMe = vscode.Uri.file(path.join(analyzerItem.uri.fsPath, "README.md"));
		if (fs.existsSync(readMe.fsPath)) {
			vscode.commands.executeCommand("markdown.showPreview", readMe);
		}
	}

	moveUp(analyzerItem: AnalyzerItem) {
		let parent = path.dirname(analyzerItem.uri.fsPath);
		const analyzersFolder = visualText.getAnalyzerDir();
		if (parent != analyzersFolder.fsPath) {
			parent = path.dirname(parent);
			const to = path.join(parent, path.basename(analyzerItem.uri.fsPath));
			dirfuncs.rename(analyzerItem.uri.fsPath, to);
			vscode.commands.executeCommand('analyzerView.refreshAll');
		} else {
			vscode.window.showInformationMessage('Already at the top');
		}
	}

	explore(analyzerItem: AnalyzerItem) {
		if (fs.existsSync(analyzerItem.uri.fsPath)) {
			visualText.openFileManager(analyzerItem.uri.fsPath);
		}
	}

	exploreAll() {
		const dir = visualText.getAnalyzerDir();
		if (fs.existsSync(dir.fsPath)) {
			visualText.openFileManager(dir.fsPath);
		}
	}

	copyAll() {
		if (visualText.hasWorkspaceFolder()) {
			const options: vscode.OpenDialogOptions = {
				canSelectMany: false,
				openLabel: 'Analyzers to here',
				defaultUri: visualText.getWorkspaceFolder(),
				canSelectFiles: false,
				canSelectFolders: true
			};
			vscode.window.showOpenDialog(options).then(selection => {
				if (!selection) {
					return;
				}
				const analyzers = visualText.getAnalyzers(false);
				const toFolder = vscode.Uri.file(selection[0].fsPath);
				for (const analyzer of analyzers) {
					const folder = path.basename(analyzer.fsPath);
					visualText.fileOps.addFileOperation(analyzer, vscode.Uri.file(path.join(toFolder.fsPath, folder)), [fileOpRefresh.UNKNOWN], fileOperation.COPY);
				}
				visualText.fileOps.startFileOps();
			});
		}
	}

	copyAnalyzer(analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder()) {
			const options: vscode.OpenDialogOptions = {
				canSelectMany: false,
				openLabel: 'Folder to copy to',
				defaultUri: visualText.getWorkspaceFolder(),
				canSelectFiles: false,
				canSelectFolders: true
			};
			vscode.window.showOpenDialog(options).then(selection => {
				if (!selection) {
					return;
				}
				const folder = path.basename(analyzerItem.uri.fsPath);
				visualText.fileOps.addFileOperation(analyzerItem.uri, vscode.Uri.file(path.join(selection[0].fsPath, folder)), [fileOpRefresh.UNKNOWN], fileOperation.COPY);
				visualText.fileOps.startFileOps();
			});
		}
	}

	dupeAnalyzer(analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder()) {
			vscode.window.showInputBox({ value: path.basename(analyzerItem.uri.fsPath), prompt: 'Enter duplicate analyzer name' }).then(newname => {
				if (newname) {
					const folder = path.dirname(analyzerItem.uri.fsPath);
					visualText.fileOps.addFileOperation(analyzerItem.uri, vscode.Uri.file(path.join(folder, newname)), [fileOpRefresh.ANALYZERS], fileOperation.COPY);
					visualText.fileOps.startFileOps();
					vscode.commands.executeCommand('analyzerView.refreshAll');
					vscode.commands.executeCommand('sequenceView.refreshAll');
				}
			});
		}
	}

	private updateTitle(uri: vscode.Uri): void {
		if (uri.fsPath.length > 0) {
			this.chosen = uri;
			const anaChosen = path.basename(uri.fsPath);
			if (anaChosen.length)
				this.analyzerView.title = `ANALYZERS (${anaChosen})`;
		} else {
			this.chosen = undefined;
			this.analyzerView.title = 'ANALYZERS';
		}
		vscode.commands.executeCommand('sequenceView.updateTitle');
	}

	private openAnalyzer(analyzerItem: AnalyzerItem): void {
		visualText.colorizeAnalyzer();
		if (analyzerItem.type == analyzerItemType.ANALYZER) {
			visualText.loadAnalyzer(analyzerItem.uri);
			this.folderUri = undefined;
		} else {
			this.folderUri = analyzerItem.uri;
		}
	}

	// #126: pick from the analyzers opened most recently, newest first.
	private async openRecentAnalyzer(): Promise<void> {
		const current = visualText.analyzer.isLoaded() ? visualText.analyzer.getAnalyzerDirectory().fsPath : '';
		const items = visualText.getRecentAnalyzers().map(uri => ({
			label: path.basename(uri.fsPath),
			description: path.dirname(uri.fsPath),
			detail: uri.fsPath === current ? 'current analyzer' : undefined,
			uri,
		}));
		if (!items.length) {
			vscode.window.showInformationMessage('No recent analyzers yet');
			return;
		}
		const picked = await vscode.window.showQuickPick(items, { title: 'Open Recent Analyzer', matchOnDescription: true });
		if (picked) {
			visualText.colorizeAnalyzer();
			visualText.loadAnalyzer(picked.uri);
			vscode.commands.executeCommand('analyzerView.refreshAll');
		}
	}

	private deleteAnalyzer(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			const items: vscode.QuickPickItem[] = [];
			let deleteDescr = '';
			deleteDescr = deleteDescr.concat('Delete \'', path.basename(analyzerItem.uri.fsPath), '\' Analyzer');
			items.push({ label: 'Yes', description: deleteDescr });
			items.push({ label: 'No', description: 'Do not delete analyzer' });

			vscode.window.showQuickPick(items, { title: 'Delete Analyzer', canPickMany: false, placeHolder: 'Choose Yes or No' }).then(selection => {
				if (!selection || selection.label == 'No')
					return;
				visualText.fileOps.addFileOperation(analyzerItem.uri, analyzerItem.uri, [fileOpRefresh.TEXT, fileOpRefresh.KB, fileOpRefresh.ANALYZERS, fileOpRefresh.ANALYZER], fileOperation.DELETE);
				visualText.fileOps.startFileOps();
			});
		}
	}

	private deleteFile(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			const items: vscode.QuickPickItem[] = [];
			let deleteDescr = '';
			deleteDescr = deleteDescr.concat('Delete file \'', path.basename(analyzerItem.uri.fsPath));
			items.push({ label: 'Yes', description: deleteDescr });
			items.push({ label: 'No', description: 'Do not delete file' });

			vscode.window.showQuickPick(items, { title: 'Delete File', canPickMany: false, placeHolder: 'Choose Yes or No' }).then(selection => {
				if (!selection || selection.label == 'No')
					return;
				visualText.fileOps.addFileOperation(analyzerItem.uri, analyzerItem.uri, [fileOpRefresh.ANALYZERS], fileOperation.DELETE);
				visualText.fileOps.startFileOps();
			});
		}
	}

	private deleteFolder(analyzerItem: AnalyzerItem): void {
		if (visualText.hasWorkspaceFolder()) {
			const itemCount = fs.readdirSync(analyzerItem.uri.fsPath).length;
			let yesDescr = '';
			let noDescr = '';
			let placeDescr = 'Choose Yes of No';
			yesDescr = yesDescr.concat('Delete empty folder \'', path.basename(analyzerItem.uri.fsPath), '\'');
			noDescr = 'Do not delete empty folder';
			if (fs.readdirSync(analyzerItem.uri.fsPath).length != 0) {
				yesDescr = `FOLDER NOT EMPTY: Delete folder and its ${itemCount} items?`;
				noDescr = 'Do not delete folder and all its contents';
				placeDescr = 'FOLDER NOT EMPTY: choose yes or no';
			}
			const items: vscode.QuickPickItem[] = [];
			items.push({ label: 'Yes', description: yesDescr });
			items.push({ label: 'No', description: noDescr });

			vscode.window.showQuickPick(items, { title: 'Delete Folder', canPickMany: false, placeHolder: placeDescr }).then(selection => {
				if (!selection || selection.label == 'No')
					return;
				visualText.fileOps.addFileOperation(analyzerItem.uri, analyzerItem.uri, [fileOpRefresh.ANALYZERS], fileOperation.DELETE);
				visualText.fileOps.startFileOps();
			});
		}
	}

	private loadExampleAnalyzers() {
		this.openFolder(visualText.getBlockAnalyzersPath());
	}

	private newAnalyzer(analyzerItem: AnalyzerItem) {
		let uri: vscode.Uri;
		if (analyzerItem == undefined) {
			uri = visualText.getAnalyzerDir();
		} else {
			uri = analyzerItem.uri;
			if (analyzerItem.type == analyzerItemType.ANALYZER)
				uri = vscode.Uri.file(path.dirname(uri.fsPath));
		}
		visualText.analyzer.newAnalyzer(uri);
	}

	async compileAnalyzer(analyzerItem: AnalyzerItem) {
		let analyzerDir: vscode.Uri;
		if (analyzerItem && analyzerItem.uri) {
			analyzerDir = dirfuncs.isDir(analyzerItem.uri.fsPath) ? analyzerItem.uri : vscode.Uri.file(path.dirname(analyzerItem.uri.fsPath));
		} else if (visualText.analyzer.isLoaded()) {
			analyzerDir = visualText.analyzer.getAnalyzerDirectory();
		} else {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		const compile = NLPCompile.attach();
		await compile.compileAnalyzer(analyzerDir);
	}

	async compileAnalyzerOnly(analyzerItem: AnalyzerItem) {
		let analyzerDir: vscode.Uri;
		if (analyzerItem && analyzerItem.uri) {
			analyzerDir = dirfuncs.isDir(analyzerItem.uri.fsPath) ? analyzerItem.uri : vscode.Uri.file(path.dirname(analyzerItem.uri.fsPath));
		} else if (visualText.analyzer.isLoaded()) {
			analyzerDir = visualText.analyzer.getAnalyzerDirectory();
		} else {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		const compile = NLPCompile.attach();
		await compile.compileAnalyzerOnly(analyzerDir);
	}

	async deployCompiledAnalyzer(analyzerItem: AnalyzerItem) {
		let analyzerDir: vscode.Uri;
		if (analyzerItem && analyzerItem.uri) {
			analyzerDir = dirfuncs.isDir(analyzerItem.uri.fsPath) ? analyzerItem.uri : vscode.Uri.file(path.dirname(analyzerItem.uri.fsPath));
		} else if (visualText.analyzer.isLoaded()) {
			analyzerDir = visualText.analyzer.getAnalyzerDirectory();
		} else {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		const compile = NLPCompile.attach();
		await compile.deployCompiledAnalyzer(analyzerDir);
	}

	// Run the cross-platform golden-file regression tester (nlp_regress.py, shipped
	// in visualText/python) over every file in the analyzer's input/ directory.
	// The semantic JSON compare is stable across cosmetic engine drift, unlike the
	// per-file line-by-line "Run Regression Test" on text/output files.
	private runRegress(analyzerItem: AnalyzerItem, command: 'test' | 'bless') {
		const analyzerDir = this.resolveRegressAnalyzerDir(analyzerItem);
		if (!analyzerDir) {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		// Default to the native (TypeScript) runner: results stream into the NLP++
		// log view and there is no python dependency. Set
		// "analyzer.regressionTerminal": true to fall back to shelling out to
		// nlp_regress.py in a terminal (useful for A/B-ing the two).
		const useTerminal = vscode.workspace.getConfiguration('analyzer').get<boolean>('regressionTerminal', false);
		if (useTerminal) {
			this.runRegressTerminal(analyzerDir, command);
			return;
		}
		if (command === 'bless')
			regressionRunner.bless(analyzerDir);
		else
			regressionRunner.test(analyzerDir);
	}

	private runRegressTerminal(analyzerDir: vscode.Uri, command: 'test' | 'bless') {
		const script = path.join(visualText.getVisualTextDirectory('python'), 'nlp_regress.py');
		if (!fs.existsSync(script)) {
			vscode.window.showErrorMessage('Regression script not found: ' + script);
			return;
		}
		const engineDir = visualText.engineDirectory().fsPath;
		const py = os.platform() === 'win32' ? 'python' : 'python3';
		const cmd = `${py} "${script}" ${command} "${analyzerDir.fsPath}" --cli --engine "${engineDir}"`;

		const termName = 'NLP++ Regression';
		let term = vscode.window.terminals.find(t => t.name === termName);
		if (!term) {
			term = vscode.window.createTerminal(termName);
		}
		term.show(true);
		term.sendText(cmd);
	}

	runRegressionTest(analyzerItem: AnalyzerItem) {
		this.runRegress(analyzerItem, 'test');
	}

	blessRegression(analyzerItem: AnalyzerItem) {
		const analyzerDir = this.resolveRegressAnalyzerDir(analyzerItem);
		if (!analyzerDir) {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		// Only warn about overwriting when goldens already exist. On the first
		// bless there is nothing to overwrite, so just create them.
		if (!regressionRunner.goldensExist(analyzerDir)) {
			this.runRegress(analyzerItem, 'bless');
			return;
		}
		vscode.window.showWarningMessage(
			'Bless will OVERWRITE the existing regression goldens (test/expected/) with the analyzer\'s CURRENT output. Only do this after confirming the current output is correct. Continue?',
			{ modal: true }, 'Bless'
		).then(choice => {
			if (choice === 'Bless') {
				this.runRegress(analyzerItem, 'bless');
			}
		});
	}

	// Resolve the analyzer directory for a regression command: the clicked tree
	// item, else the loaded analyzer, else undefined.
	private resolveRegressAnalyzerDir(analyzerItem?: AnalyzerItem): vscode.Uri | undefined {
		if (analyzerItem && analyzerItem.uri) {
			return dirfuncs.isDir(analyzerItem.uri.fsPath) ? analyzerItem.uri : vscode.Uri.file(path.dirname(analyzerItem.uri.fsPath));
		}
		if (visualText.analyzer.isLoaded()) {
			return visualText.analyzer.getAnalyzerDirectory();
		}
		return undefined;
	}

	public deleteAllAnalyzerLogs() {
		if (visualText.hasWorkspaceFolder()) {

			const items: vscode.QuickPickItem[] = [];
			let deleteDescr = '';
			deleteDescr = deleteDescr.concat('Delete log directories for all analyzers?');
			items.push({ label: 'Yes', description: deleteDescr });
			items.push({ label: 'No', description: 'Do not delete analyzers log files' });

			vscode.window.showQuickPick(items, { title: 'Delete ALL Analyzer Logs', canPickMany: false, placeHolder: 'Choose Yes or No' }).then(selection => {
				if (!selection || selection.label == 'No')
					return;
				this.deleteAllAnalyzerLogDirs();
				visualText.fileOps.startFileOps();
			});
		}
	}

	// Rewrite L("con") as L.con, and N("pos",2) as N2.pos, in an analyzer or in all
	// those in a folder. Only the analyzers that still do the same are changed.
	async convertVariables(analyzerItem: AnalyzerItem | undefined, folder = this.resolveRegressAnalyzerDir(analyzerItem)?.fsPath) {
		const title = 'Convert to Dot Notation';
		if (!folder) {
			vscode.window.showWarningMessage('No analyzer loaded. Open an analyzer first.');
			return;
		}
		try {
			// The files on disk are what gets converted, so unsaved edits go there first.
			for (const doc of vscode.workspace.textDocuments) {
				const inside = path.relative(folder, doc.uri.fsPath);
				if (doc.isDirty && doc.uri.scheme === 'file' && !inside.startsWith('..') && !path.isAbsolute(inside) && !await doc.save()) {
					vscode.window.showWarningMessage(`Could not save ${inside}. Nothing was changed.`);
					return;
				}
			}

			const analyzers = findAnalyzers([folder]);
			const work = analyzers.filter(hasWork).length;
			if (!work && !analyzers.some(a => a.problem)) {
				vscode.window.showInformationMessage(analyzers.length ? 'Nothing to convert: no variables are left in the older notation.' : 'There are no analyzers in this folder.');
				return;
			}

			const engine = openEngine(visualText.engineDirectory().fsPath);
			const problem = engineProblem(engine);
			if (problem) {
				vscode.window.showWarningMessage(`${problem} Update the NLP++ engine first. Nothing was changed.`);
				return;
			}
			const project = projectOf(folder);
			const pins = findOldPins(project);
			if (pins.length) {
				const choice = await vscode.window.showWarningMessage('This project uses an NLP++ engine that is too old to read dot notation.', {
					modal: true,
					detail: `${pinLines(pins, project).join('\n')}\n\nUpdate it first, then convert. If these analyzers don't run on that engine, you can convert now.`,
				}, 'Convert Anyway');
				if (choice !== 'Convert Anyway') return;
			}

			const finished = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, async (progress, token) => {
				const stop = new AbortController();
				token.onCancellationRequested(() => stop.abort());
				progress.report({ message: `checking that ${count(work, 'analyzer')} will still do the same...` });
				try {
					await checkAnalyzers(engine, analyzers, stop.signal, done => progress.report({ message: `checked ${done} of ${work}`, increment: 100 / work }));
					return true;
				} catch (err) {
					if (stop.signal.aborted) return false;
					throw err;
				}
			});
			if (!finished) return;

			const ready = analyzers.filter(isReady).length;
			const stays = staysAsIs(analyzers);
			const detail = report(analyzers, true).slice(0, 15);
			if (stays.length) detail.push(`${count(stays.length, 'variable')} will stay as written, and will still work.`);
			if (!ready) {
				vscode.window.showWarningMessage('Nothing was changed.', { modal: true, detail: detail.join('\n') });
				return;
			}
			detail.push('', 'L("con") becomes L.con, and N("pos",2) becomes N2.pos. The originals are saved in a backup folder.');
			const choice = await vscode.window.showInformationMessage(`Convert ${count(ready, 'analyzer')} to dot notation?`, { modal: true, detail: detail.join('\n') }, 'Convert');
			if (choice !== 'Convert') return;

			const result = convertAnalyzers(analyzers);
			for (const a of result.failed) vscode.window.showErrorMessage(`'${a.name}' was not converted: ${a.problem}`);
			if (!result.converted.length) return;
			if (await vscode.window.showInformationMessage(`Converted ${count(result.converted.length, 'analyzer')}. To undo, copy the originals back.`, 'Show Originals') === 'Show Originals')
				vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(result.backups[0]));
		} catch (err) {
			vscode.window.showErrorMessage(`Could not convert: ${err instanceof Error ? err.message : err}`);
		}
	}

	public deleteAnalyzerLogs(analyzerItem: AnalyzerItem) {
		if (visualText.hasWorkspaceFolder()) {
			const items: vscode.QuickPickItem[] = [];
			let deleteDescr = '';
			const analyzerName = path.basename(analyzerItem.uri.fsPath);
			deleteDescr = deleteDescr.concat('Delete log directories for \'', analyzerName, '\'?');
			items.push({ label: 'Yes', description: deleteDescr });
			items.push({ label: 'No', description: 'Do not delete analyzer log files' });

			vscode.window.showQuickPick(items, { title: 'Delete Analyzer', canPickMany: false, placeHolder: 'Choose Yes or No' }).then(selection => {
				if (!selection || selection.label == 'No')
					return;

				textView.deleteFolderLogs(analyzerItem.uri);
				visualText.fileOps.startFileOps();
			});
		}
	}

	public deleteLogDirs(dir: vscode.Uri) {
		const outputDir = vscode.Uri.file(path.join(dir.fsPath, "output"));
		this.deleteDirFiles(outputDir);
		const logDir = vscode.Uri.file(path.join(dir.fsPath, "logs"));
		this.deleteDirFiles(logDir);
	}

	public deleteDirFiles(dir: vscode.Uri) {
		const files = dirfuncs.getFiles(dir);
		for (const file of files) {
			visualText.fileOps.addFileOperation(file, file, [fileOpRefresh.ANALYZERS], fileOperation.DELETE);
		}
	}

	public deleteAllAnalyzerLogDirs() {
		if (vscode.workspace.workspaceFolders) {
			const analyzerUris = visualText.getAnalyzers(true);
			for (const analyzerUri of analyzerUris) {
				textView.deleteFolderLogs(analyzerUri);
			}
		}
	}
}
