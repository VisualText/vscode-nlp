import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { execFile, ChildProcess } from 'child_process';
import { dirfuncs } from './dirfuncs';
import { TextFile, nlpFileType } from './textFile';
import { visualText } from './visualText';
import { logView, logLineType } from './logView';
import { SequenceFile } from './sequence';
import { sequenceView } from './sequenceView';
import { nlpStatusBar, DevMode, RunMode } from './status';
import { outputView, outputFileType } from './outputView';
import { ReformatType as reformatType } from './format/types';
import { formatRuleText } from './format/rulesRegion';
import { refreshEngineDiagnostics } from './language/engineDiagnostics';
import * as telemetry from './telemetry/telemetry';
import { analyzerOutputLines, lastTreePass } from './output/analyzerOutput';
import { generatorChanged, kbOutputsOf } from './session/kbGen';

// First engine with -DICTSOURCE (nlp-engine#432).
const DICT_SOURCE_ENGINE = '4.2.33';
// First engine with -TIMELIMIT; a run it stops exits 2.
const TIME_LIMIT_ENGINE = '4.2.41';
// First engine that exits 1 for bad arguments or a missing analyzer, input or
// output folder. Older engines exit 0 for a missing input.
const EXIT_CODES_ENGINE = '4.2.51';

function engineAtLeast(version: string): boolean {
	return !!visualText.engineVersion && visualText.versionCompare(visualText.engineVersion, version) >= 0;
}

/** Explain a nonzero engine exit code, or return '' when the code tells nothing more. */
const ANALYZER_MAX_BUFFER = 512 * 1024 * 1024;

function exitCodeMessage(code: unknown, timeLimit: number): string {
	if (code === 2 && timeLimit > 0)
		return `Analysis stopped: it ran past the time limit of ${timeLimit} seconds (setting analyzer.timeLimit)`;
	if (code === 1 && engineAtLeast(EXIT_CODES_ENGINE))
		return 'Engine stopped before analyzing: bad arguments, or the analyzer, input or output folder is missing (see output/stderr.log)';
	return '';
}

let analyzerOutputChannel: vscode.OutputChannel | undefined;

/** Show what the analyzer printed with cout() in the "NLP++ Analyzer Output" panel. */
function showAnalyzerOutput(filename: string, stdout: string) {
	const lines = analyzerOutputLines(stdout);
	if (!lines.length)
		return;
	if (!analyzerOutputChannel)
		analyzerOutputChannel = vscode.window.createOutputChannel('NLP++ Analyzer Output');
	analyzerOutputChannel.appendLine('--- ' + filename + ' ---');
	for (const line of lines)
		analyzerOutputChannel.appendLine(line);
	analyzerOutputChannel.show(true);
}

export enum anaQueueStatus { UNKNOWN, RUNNING, DONE, FAILED }
export enum analyzerStatus { UNKNOWN, ANALYZING, DONE, FAILED }
export enum analyzerOperation { UNKNOWN, RUN, STOP }
export enum analyzerType { UNKNOWN, FILE, DIRECTORY }
export { reformatType };

interface analyzerRun {
	uri: vscode.Uri;
	operation: analyzerOperation;
	status: analyzerStatus;
	type: analyzerType;
}

export let nlpFile: NLPFile;
export class NLPFile extends TextFile {

	public anaQueue: analyzerRun[] = new Array();
	public timerStatus: anaQueueStatus = anaQueueStatus.UNKNOWN;
	private timerID = 0;
	private stopAllFlag: boolean = false;
	// #272: a text to run again once the current queue is done, because a KB
	// generator pass just rebuilt part of kb/user.
	private kbRerun: vscode.Uri | undefined;
	// The running nlp.exe, so Cancel and the status bar stop button end this
	// run only, not every nlp.exe on the machine.
	private child: ChildProcess | undefined;
	private canceled = false;

	constructor(filepath: string = '', separateLines: boolean = true, text: string = '') {
		super();
		if (text.length)
			this.setText(text, separateLines);
		else if (filepath.length)
			this.setFile(vscode.Uri.file(filepath), separateLines);
	}

	analyze(filepath: vscode.Uri) {

		if (visualText.processID) {
			vscode.window.showWarningMessage("Analyzer already running");
			return;
		}

		vscode.window.withProgress({
			location: vscode.ProgressLocation.Notification,
			title: "Analyzer",
			cancellable: true
		}, async (progress, token) => {
			token.onCancellationRequested(() => {
				// Not nlpStatusBar.analyzerButton(): before nlp.exe starts it would
				// read the click as Run and start another analysis.
				visualText.nlp.stopAll();
				visualText.nlp.killAnalyzer();
				console.log("User canceled analyzer");
				return;
			});

			// Check to see if the engine executable is there
			const exe = visualText.exePath().fsPath;
			if (!exe.length || !fs.existsSync(exe)) {
				vscode.window.showErrorMessage("NLP Engine missing", "Download Now").then(_response => {
					visualText.startUpdater();
				});
			}

			const engineDir = path.dirname(exe);
			visualText.readState();
			vscode.commands.executeCommand('workbench.action.files.saveAll');

			// No increment: the engine reports no progress, so a bar that jumps to 10% and
			// sits there says nothing. Without one VSCode shows its indeterminate bar, and
			// the elapsed time ticks in the message below (#370).
			progress.report({ message: "Running..." });

			// Delete files in output directory
			dirfuncs.emptyDir(visualText.analyzer.getOutputDirectory().fsPath);
			dirfuncs.emptyDir(visualText.analyzer.getLogDirectory().fsPath);

			const filestr = filepath.fsPath;

			visualText.analyzer.setCurrentTextFile(filepath);
			visualText.analyzer.saveAnalyzerState();

			const filename = path.basename(filepath.fsPath);
			const typeStr = dirfuncs.isDir(filepath.fsPath) ? 'directory' : 'file';
			const analyzeStart = Date.now();
			logView.clearLogs();
			logView.addMessage('Analyzing ' + typeStr + ': ' + filename, logLineType.ANALYER_OUTPUT, filepath);
			vscode.commands.executeCommand('logView.refreshAll');
			outputView.setType(outputFileType.ALL);

			const pos = filestr.search('input');
			const anapath = filestr.substring(0, pos);

			const mode = nlpStatusBar.getDevMode();
			const devFlagStr = mode == DevMode.DEV ? '-DEV' : mode == DevMode.SILENT ? '-SILENT' : '';

			const runMode = nlpStatusBar.getRunMode();
			const usingCompiled = runMode === RunMode.COMPILED || runMode === RunMode.COMPILED_KB || runMode === RunMode.COMPILED_ANALYZER;
			// Anonymous: how the run was configured. No file names, paths, or content.
			// Sent up front so a run that hangs or crashes the host still shows up;
			// the outcome and timings follow in analyzer.done / analyzer.failed.
			// `example` is present only when the analyzer being run lives under a
			// directory the extension itself ships -- a template, or an analyzer from
			// the public analyzers repo (including ones nested in grouping folders).
			// publicAnalyzerName() returns undefined for anything else, so a user's
			// own analyzer name is absent rather than redacted.
			const exampleName = visualText.publicAnalyzerName(visualText.analyzer.getAnalyzerDirectory());
			const runProps: Record<string, string> = {
				mode: usingCompiled ? 'compiled' : 'interpreted',
				runMode: RunMode[runMode],
				devMode: DevMode[mode],
				target: typeStr, // "file" or "directory" -- not the name
			};
			if (exampleName) runProps.example = exampleName;
			telemetry.sendEvent('analyzer.run', runProps);
			if (usingCompiled) {
				const staged = visualText.nlp.stageCompiledAnalyzer(anapath, engineDir, filepath, runMode);
				if (!staged) {
					visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.FAILED);
					vscode.commands.executeCommand('logView.refreshAll');
					return;
				}
			}

			const args: string[] = ['-ANA', '"' + anapath + '"', '-WORK', '"' + engineDir + '"'];
			// -COMPILED loads bin/run.dll as the analyzer body, so it is passed for both
			// COMPILED (analyzer + KB) and COMPILED_ANALYZER (analyzer only). COMPILED_KB keeps
			// the analyzer interpreted; consh independently auto-loads bin/kb.dll when present
			// (nlp_engine.cpp line 248 hardcodes the compiled-KB attempt with interpreted fallback).
			if (runMode === RunMode.COMPILED || runMode === RunMode.COMPILED_ANALYZER) {
				args.push('-COMPILED');
			}
			args.push('"' + filestr + '"', devFlagStr);
			// Nodes built from .dict entries then name the entry's file and line,
			// so Rule Fired on the tree opens it (#475). Engines before 4.2.33
			// reject the switch and exit, so it goes only to newer ones.
			if (mode == DevMode.DEV
				&& vscode.workspace.getConfiguration('analyzer').get<boolean>('dictSource', true)
				&& engineAtLeast(DICT_SOURCE_ENGINE)) {
				args.push('-DICTSOURCE');
			}
			// A runaway analyzer stops on its own at the next while turn or pass.
			let timeLimit = Math.floor(vscode.workspace.getConfiguration('analyzer').get<number>('timeLimit', 0) || 0);
			if (timeLimit > 0 && engineAtLeast(TIME_LIMIT_ENGINE))
				args.push('-TIMELIMIT', String(timeLimit));
			else
				timeLimit = 0;

			// Canceled while saving and staging: do not start nlp.exe at all.
			if (token.isCancellationRequested) {
				visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.FAILED);
				logView.addMessage('Analysis canceled', logLineType.ANALYER_OUTPUT, filepath);
				vscode.commands.executeCommand('logView.refreshAll');
				return;
			}

			visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.ANALYZING);

			return new Promise(resolveRun => {
				const tick = setInterval(() => {
					progress.report({ message: `Running ${filename}... ${Math.round((Date.now() - analyzeStart) / 1000)}s` });
				}, 1000);
				const resolve = (result: string) => {
					clearInterval(tick);
					resolveRun(result);
				};
				nlpStatusBar.analyzerButton(false);
				const execStart = Date.now();
				visualText.nlp.canceled = false;
				// maxBuffer: the 1 MB default kills an analyzer that prints a lot with cout().
				const child = execFile(exe, args, { maxBuffer: ANALYZER_MAX_BUFFER }, (err, stdout, stderr) => {
					const procWall = Date.now() - execStart;
					const canceled = visualText.nlp.canceled;
					visualText.nlp.canceled = false;
					visualText.nlp.child = undefined;
					const outputDir = path.join(visualText.getCurrentAnalyzer().fsPath, "output");
					const outFile = vscode.Uri.file(path.join(outputDir, 'stdout.log'));
					const errFile = vscode.Uri.file(path.join(outputDir, 'stderr.log'));
					dirfuncs.writeFile(outFile.fsPath, stdout);
					dirfuncs.writeFile(errFile.fsPath, stderr);
					showAnalyzerOutput(filename, stdout || '');
					if (canceled) {
						logView.addMessage('Analysis canceled', logLineType.ANALYER_OUTPUT, vscode.Uri.file(filestr));
						visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.FAILED);
						nlpStatusBar.resetAnalyzerButton();
						vscode.commands.executeCommand('sequenceView.refreshAll');
						vscode.commands.executeCommand('outputView.refreshAll');
						vscode.commands.executeCommand('logView.refreshAll');
						resolve('Canceled');
						return;
					}
					console.log('stdout: ' + stdout);
					console.log('stderr: ' + stderr);
					let syntaxError = logView.syntaxErrorsOutput('err.log');
					if (!syntaxError)
						syntaxError = logView.syntaxErrorsLog('make_ana');
					// Update inline editor squiggles from err.log (clears them on success).
					refreshEngineDiagnostics();
					if (err || syntaxError) {
						// Which kind of failure, and how long it took to get there. The
						// engine's own message is deliberately not sent: it embeds paths.
						telemetry.sendError('analyzer.failed', syntaxError ? 'syntax' : 'exec', {
							secs: Math.round((Date.now() - analyzeStart) / 100) / 10,
						});
						if (err) {
							const exitMsg = exitCodeMessage(err.code, timeLimit);
							logView.addMessage(exitMsg || err.message, logLineType.ANALYER_OUTPUT, vscode.Uri.file(filestr));
							if (exitMsg)
								vscode.window.showWarningMessage(exitMsg);
						}
						visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.FAILED);
						nlpStatusBar.resetAnalyzerButton();
						if (syntaxError)
							logView.loadMakeAna(false);
						else if (!logView.makeAna(false))
							logView.loadAnalyzerOuts(false);

						// #785: the passes that ran before the error left their parse
						// trees, which are the best clue to what went wrong. Refresh the
						// sequence so each of those passes offers its tree, and list the
						// trees in the output view.
						const logDir = filestr + visualText.LOG_SUFFIX;
						const lastTree = fs.existsSync(logDir) && dirfuncs.isDir(logDir) ? lastTreePass(fs.readdirSync(logDir)) : 0;
						if (lastTree > 0) {
							outputView.setType(outputFileType.TREE);
							logView.addMessage(`Parse trees for passes up to ${lastTree} are in the output view, and on each of those passes in the sequence`, logLineType.ANALYER_OUTPUT, vscode.Uri.file(filestr));
						}
						vscode.commands.executeCommand('sequenceView.refreshAll');
						vscode.commands.executeCommand('textView.refreshAll');
						vscode.commands.executeCommand('outputView.refreshAll');
						vscode.commands.executeCommand('logView.refreshAll');
						resolve('Failed');
					} else {
						const engineOut = (stdout || '') + '\n' + (stderr || '');
						// Flat, additive timing breakdown. Every segment is disjoint, so the
						// segments sum exactly to the total wall-clock time.
						const round2 = (n: number) => Math.round(n * 100) / 100;
						const totalRaw = (Date.now() - analyzeStart) / 1000;
						const setupRaw = (execStart - analyzeStart) / 1000;   // saveAll, empty dirs, staging DLLs
						const procRaw = procWall / 1000;                      // whole nlp.exe process
						const postRaw = totalRaw - setupRaw - procRaw;        // parsing, writes, view refreshes
						// Engine's own sub-timings (measured inside nlp.exe, nested in procRaw).
						// The engine reports: KB load, analyzer load (compiled or interpreted),
						// and the analyze loop itself.
						const kbMatch = engineOut.match(/Loaded knowledge base:\s*([0-9.]+)/);
						const anaMatch = engineOut.match(/Loaded (compiled analyzer|analyzer):\s*([0-9.]+)/);
						const execMatch = engineOut.match(/Exec analyzer time\s*=\s*([0-9.]+)/);
						// Lazy loading: when active the engine reads the *full.kbb / *full.dict
						// on demand and reports a per-type read time. These are a breakdown of
						// the KB-load segment (not additional segments), so they are shown as
						// indented sub-lines. The KB (.kbb) and the dictionary (.dict) are
						// reported separately.
						// One "Lazy-loading words from <path>" line per file the engine loaded
						// on demand; collect them all so each gets its own summary line.
						const lazyFiles: string[] = [];
						const lazyRe = /Lazy-loading words from ([^\r\n\]]+)/gi;
						let lazyM: RegExpExecArray | null;
						while ((lazyM = lazyRe.exec(engineOut)) !== null)
							lazyFiles.push(lazyM[1].trim());
						// Read times are reported per type (all .kbb together, all .dict together).
						const kbbReadMatch = engineOut.match(/READ kbb files time\s*=\s*([0-9.]+)/);
						const dictReadMatch = engineOut.match(/READ dict files time\s*=\s*([0-9.]+)/);
						const kbSec = kbMatch ? parseFloat(kbMatch[1]) : 0;
						const anaSec = anaMatch ? parseFloat(anaMatch[2]) : 0;
						const execSec = execMatch ? parseFloat(execMatch[1]) : 0;
						const rTotal = round2(totalRaw);
						const rSetup = round2(setupRaw);
						const rKb = round2(kbSec);
						const rAna = round2(anaSec);
						const rExec = round2(execSec);
						const rPost = round2(postRaw);
						// Process startup/shutdown left over after KB load, analyzer load, and the
						// analyze loop. Also absorbs rounding so the column sums to the total.
						const rEngine = round2(rTotal - rSetup - rKb - rAna - rExec - rPost);
						const secs = rTotal.toFixed(2);
						const summary: string[] = ['Analyzing ' + typeStr + ': ' + filename];
						summary.push('Setup (extension): ' + rSetup.toFixed(2) + ' sec');
						summary.push('Engine startup: ' + rEngine.toFixed(2) + ' sec');
						if (kbMatch)
							summary.push('Loaded knowledge base: ' + rKb.toFixed(2) + ' sec');
						// One line per lazy-loaded file. These render whether or not an eager
						// "Loaded knowledge base" line was present (a lazy KB replaces it), and
						// are indented as a sub-line only when it is. The per-type read time is
						// attached to the first file of each type, since it is an aggregate.
						const lazyTimeShown = new Set<string>();
						for (const lazyFile of lazyFiles) {
							const isDict = /\.dict$/i.test(lazyFile);
							const readMatch = isDict ? dictReadMatch : kbbReadMatch;
							const typeKey = isDict ? 'dict' : 'kbb';
							let timeStr = '';
							if (readMatch && !lazyTimeShown.has(typeKey)) {
								timeStr = ': ' + round2(parseFloat(readMatch[1])).toFixed(2) + ' sec';
								lazyTimeShown.add(typeKey);
							} else if (readMatch) {
								timeStr = ' (incl. above)';
							}
							summary.push((kbMatch ? '  ' : '') + 'Lazy-loaded ' + path.basename(lazyFile) + timeStr);
						}
						if (anaMatch)
							summary.push('Loaded ' + anaMatch[1] + ': ' + rAna.toFixed(2) + ' sec');
						if (execMatch)
							summary.push('Exec analyzer time: ' + rExec.toFixed(2) + ' sec');
						summary.push('Post-processing (extension): ' + rPost.toFixed(2) + ' sec');
						summary.push('Done analyzing ' + typeStr + ': ' + filename + '  (' + secs + ' sec)');
						// The same disjoint segments the summary above shows, as anonymous
						// numbers: where analysis time actually goes in the field, split by
						// run mode. Seconds and counts only -- no names, sizes, or content.
						telemetry.sendEvent('analyzer.done', runProps, {
							secs: rTotal,
							setup: rSetup,
							engine: rEngine,
							kb: rKb,
							load: rAna,
							exec: rExec,
							post: rPost,
							lazy: lazyFiles.length,
						});
						// Persist the concise timing summary to its own log file (retrievable via the toolbar).
						dirfuncs.writeFile(visualText.analyzer.getOutputDirectory('analyze.log').fsPath, summary.join('\n') + '\n');
						// The "Analyzing" line is already live in the log; show the rest.
						for (const line of summary.slice(1))
							logView.addMessage(line, logLineType.ANALYER_OUTPUT, vscode.Uri.file(filestr));
						visualText.analyzer.saveCurrentFile(filepath);
						vscode.commands.executeCommand('textView.refreshAll');
						vscode.commands.executeCommand('outputView.refreshAll');
						vscode.commands.executeCommand('sequenceView.refreshAll');
						vscode.commands.executeCommand('analyzerView.refreshAll');
						vscode.commands.executeCommand('kbView.refreshAll');
						vscode.commands.executeCommand('logView.refreshAll');
						visualText.nlp.setAnalyzerStatus(filepath, analyzerStatus.DONE);
						nlpStatusBar.resetAnalyzerButton();
						if (visualText.nlp.copyKbGeneratorOutput(filepath)) {
							// Queue the second run for when this queue finishes; running
							// it now would share the queue entry of this one.
							visualText.nlp.kbRerun = filepath;
							if (visualText.nlp.timerID == 0)
								visualText.nlp.startKbRerun();
						}
						resolve('Processed');
					}
				});
				visualText.nlp.child = child;
				visualText.processID = child.pid ?? 0;
			});
		});
	}

	public stopAll() {
		visualText.nlp.stopAllFlag = true;
	}

	/** End the nlp.exe this window started, if it is still running. */
	public killAnalyzer(): boolean {
		const child = visualText.nlp.child;
		if (!child || child.exitCode !== null || child.signalCode !== null)
			return false;
		visualText.nlp.canceled = true;
		child.kill();
		return true;
	}

	public stageCompiledAnalyzer(anapath: string, engineDir: string, filepath: vscode.Uri, runMode: RunMode = RunMode.COMPILED): boolean {
		const analyzerName = path.basename(anapath.replace(/[\\/]+$/, ''));
		const platform = os.platform();
		const ext = platform === 'win32' ? '.dll' : platform === 'darwin' ? '.dylib' : '.so';
		// Library naming mirrors the compile targets in compile.ts:
		//   COMPILED_KB       -> kb.<ext>
		//   COMPILED_ANALYZER -> analyzer.<ext>
		//   COMPILED          -> <analyzerName>.<ext>
		const libBaseName =
			runMode === RunMode.COMPILED_KB ? 'kb' :
			runMode === RunMode.COMPILED_ANALYZER ? 'analyzer' :
			analyzerName;
		const compiledLibName = `${libBaseName}${ext}`;
		const compiledLib = path.join(anapath, compiledLibName);

		if (!fs.existsSync(compiledLib)) {
			logView.addMessage(`Compiled library not found: ${compiledLib}`, logLineType.ANALYER_OUTPUT, filepath);
			const primaryAction =
				runMode === RunMode.COMPILED_KB ? 'Compile KB' :
				runMode === RunMode.COMPILED_ANALYZER ? 'Compile Analyzer Only' :
				'Compile Analyzer and KB';
			vscode.window.showErrorMessage(
				`Compiled library not found: ${compiledLibName}. ${primaryAction} first, or switch the run mode back to Interpreted.`,
				primaryAction
			).then(choice => {
				if (choice === 'Compile Analyzer and KB') {
					vscode.commands.executeCommand('analyzerView.compileAnalyzer');
				} else if (choice === 'Compile Analyzer Only') {
					vscode.commands.executeCommand('analyzerView.compileAnalyzerOnly');
				} else if (choice === 'Compile KB') {
					vscode.commands.executeCommand('kbView.compileKB');
				}
			});
			return false;
		}

		try {
			// The engine reads compiled artifacts from <analyzerDir>/bin/:
			//   - load_compiled() (lite/nlp.cpp:1238) loads bin/run.<ext> as the analyzer
			//     body when -COMPILED is passed. <ext> is dll on Windows, so on Linux/macOS.
			//   - consh (cs/libconsh/cg.cpp:168) loads bin/kb.<ext> as the compiled KB
			//     whenever it exists (auto-detected, regardless of -COMPILED).
			// In both cases "appdir" is the analyzer directory, not -WORK.
			const binDir = path.join(anapath, 'bin');
			if (!fs.existsSync(binDir)) {
				fs.mkdirSync(binDir, { recursive: true });
			}
			// nlp.exe build flavor decides whether it loads the ANSI or unicode name;
			// stage both so the engine finds whichever it expects.
			if (runMode === RunMode.COMPILED_KB) {
				// KB compiled, analyzer interpreted.
				fs.copyFileSync(compiledLib, path.join(binDir, `kb${ext}`));
				fs.copyFileSync(compiledLib, path.join(binDir, `kbu${ext}`));
				logView.addMessage(`Staged ${compiledLibName} as ${path.join(binDir, `kb${ext}`)} (and kbu${ext})`, logLineType.ANALYER_OUTPUT, filepath);
			} else if (runMode === RunMode.COMPILED_ANALYZER) {
				// Analyzer compiled, KB interpreted. Stage only the analyzer body and remove
				// any stale bin/kb<ext> left by a prior COMPILED run so consh auto-detection
				// falls back to interpreting the KB instead of loading a stale compiled one.
				fs.copyFileSync(compiledLib, path.join(binDir, `run${ext}`));
				fs.copyFileSync(compiledLib, path.join(binDir, `runu${ext}`));
				for (const stale of [`kb${ext}`, `kbu${ext}`]) {
					const stalePath = path.join(binDir, stale);
					if (fs.existsSync(stalePath)) fs.unlinkSync(stalePath);
				}
				logView.addMessage(`Staged ${compiledLibName} as ${path.join(binDir, `run${ext}`)} (and runu${ext}); KB interpreted`, logLineType.ANALYER_OUTPUT, filepath);
			} else {
				// Analyzer + KB compiled together.
				fs.copyFileSync(compiledLib, path.join(binDir, `run${ext}`));
				fs.copyFileSync(compiledLib, path.join(binDir, `runu${ext}`));
				// The full-analyzer compile globs run/*.cpp AND kb/*.cpp into one library, so
				// the same library exports both run_analyzer and kb_setup. Stage it as
				// bin/kb<ext> too so consh's compiled-KB load succeeds instead of falling
				// back to interpreted.
				fs.copyFileSync(compiledLib, path.join(binDir, `kb${ext}`));
				fs.copyFileSync(compiledLib, path.join(binDir, `kbu${ext}`));
				logView.addMessage(`Staged ${compiledLibName} as ${path.join(binDir, `run${ext}`)}, runu${ext}, kb${ext}, kbu${ext}`, logLineType.ANALYER_OUTPUT, filepath);
			}
			return true;
		} catch (err: any) {
			const detail = err && err.message ? err.message : String(err);
			logView.addMessage(`Failed to stage compiled analyzer library: ${detail}`, logLineType.ANALYER_OUTPUT, filepath);
			vscode.window.showErrorMessage(`Failed to stage compiled analyzer library: ${detail}`);
			return false;
		}
	}

	public setAnalyzerStatus(uri: vscode.Uri, status: analyzerStatus) {
		for (const o of visualText.nlp.anaQueue) {
			if (o.uri.fsPath == uri.fsPath) {
				o.status = status;
				break;
			}
		}
	}

	public addAnalyzer(uri: vscode.Uri, type: analyzerType) {
		if (type == analyzerType.FILE) {
			this.anaQueue.push({ uri: uri, operation: analyzerOperation.RUN, status: analyzerStatus.UNKNOWN, type: type });
		} else {
			this.addDirsRecursive(uri, type);
		}
	}

	private addDirsRecursive(dir: vscode.Uri, type: analyzerType) {
		const files = dirfuncs.getFiles(dir);
		if (files.length > 0 && !dirfuncs.directoryIsLog(dir.fsPath)) {
			this.anaQueue.push({ uri: dir, operation: analyzerOperation.RUN, status: analyzerStatus.UNKNOWN, type: type });
		}
		const dirs = dirfuncs.getDirectories(dir);
		for (const subdir of dirs) {
			this.addDirsRecursive(subdir, type);
		}
	}

	public startAnalyzer(mils: number = 100) {
		if (visualText.nlp.timerID == 0) {
			logView.clearLogs(false);
			vscode.commands.executeCommand('logView.clear');
			visualText.debugMessage('Analyzing...', logLineType.ANALYER_OUTPUT);
			visualText.nlp.timerID = +setInterval(this.analyzerTimer, mils);
		}
	}

	analyzerTimer() {
		let op: analyzerRun = visualText.nlp.anaQueue[0];
		let alldone = true;

		if (visualText.nlp.stopAllFlag) {
			visualText.nlp.shutDown();
			return;
		}

		for (const o of visualText.nlp.anaQueue) {
			if (o.status == analyzerStatus.UNKNOWN || o.status == analyzerStatus.ANALYZING) {
				op = o;
				alldone = false;
				break;
			}
			else if (o.status != analyzerStatus.FAILED && o.status != analyzerStatus.DONE) {
				alldone = false;
			}
		}
		if (alldone) {
			vscode.commands.executeCommand('setContext', 'anaOps.running', false);
			visualText.nlp.stopAllFlag = false;
			visualText.nlp.timerStatus = anaQueueStatus.DONE;
		} else {
			vscode.commands.executeCommand('setContext', 'anaOps.running', true);
			visualText.nlp.timerStatus = anaQueueStatus.RUNNING;
		}

		//SIMPLE STATE MACHINE
		switch (visualText.nlp.timerStatus) {
			case anaQueueStatus.RUNNING: {
				if (op.status == analyzerStatus.UNKNOWN) {
					switch (op.operation) {
						case analyzerOperation.RUN: {
							op.status = analyzerStatus.ANALYZING;
							visualText.nlp.analyze(op.uri);
							break;
						}
					}
				}
				break;
			}
			case anaQueueStatus.DONE: {
				visualText.nlp.shutDown();
				break;
			}
		}
	}

	shutDown() {
		const stopped = visualText.nlp.stopAllFlag;
		clearInterval(visualText.nlp.timerID);
		visualText.debugMessage('Analyzing done', logLineType.ANALYER_OUTPUT);
		visualText.nlp.stopAllFlag = false;
		visualText.nlp.timerID = 0;
		visualText.nlp.anaQueue = [];
		if (stopped)
			visualText.nlp.kbRerun = undefined;
		else if (visualText.nlp.kbRerun)
			visualText.nlp.startKbRerun();
	}

	private startKbRerun() {
		const uri = visualText.nlp.kbRerun;
		visualText.nlp.kbRerun = undefined;
		if (!uri) return;
		visualText.nlp.addAnalyzer(uri, analyzerType.FILE);
		visualText.nlp.startAnalyzer();
	}

	// #272: after a successful run of one text, copy into kb/user the .kbb/.dict
	// files that each changed KB generator pass wrote to the run's log folder.
	// Returns true when something was copied, i.e. the text should run again.
	// A generator counts as changed until its output has been copied once since
	// its last edit, so the second run copies nothing and does not repeat.
	copyKbGeneratorOutput(textFile: vscode.Uri): boolean {
		if (!vscode.workspace.getConfiguration('nlp').get<boolean>('analyzer.regenerateKB', false))
			return false;
		const analyzer = visualText.analyzer;
		const logDir = textFile.fsPath + visualText.LOG_SUFFIX;
		if (dirfuncs.isDir(textFile.fsPath) || !dirfuncs.isDir(logDir))
			return false;
		const kbUser = analyzer.getAnalyzerDirectory(path.join('kb', 'user')).fsPath;
		const copied: string[] = [];
		for (const name of analyzer.getKbGenerators()) {
			const pass = analyzer.seqFile.getPasses().find(p => p.name == name);
			if (!pass || !fs.existsSync(pass.uri.fsPath))
				continue;
			const modified = fs.statSync(pass.uri.fsPath).mtimeMs;
			if (!generatorChanged(modified, analyzer.kbGeneratorCopied(name)))
				continue;
			const outputs = kbOutputsOf(fs.readFileSync(pass.uri.fsPath, 'utf8')).filter(f => fs.existsSync(path.join(logDir, f)));
			if (!outputs.length)
				continue;
			fs.mkdirSync(kbUser, { recursive: true });
			for (const f of outputs) {
				fs.copyFileSync(path.join(logDir, f), path.join(kbUser, f));
				copied.push(f);
			}
			analyzer.setKbGeneratorCopied(name, modified);
		}
		if (!copied.length)
			return false;
		logView.addMessage(`KB generator output copied to kb/user: ${copied.join(', ')}. Running ${path.basename(textFile.fsPath)} again with it.`, logLineType.ANALYER_OUTPUT, textFile);
		vscode.commands.executeCommand('kbView.refreshAll');
		vscode.commands.executeCommand('logView.refreshAll');
		return true;
	}

	insertRule(ruleStr: string) {
		visualText.colorizeAnalyzer();
		vscode.window.showTextDocument(this.getUri(), { viewColumn: vscode.ViewColumn.Beside }).then(editor => {
			const len = this.getText().length
			const pos = editor.document.positionAt(len);
			editor.edit(edit => {
				edit.insert(pos, ruleStr);
			});
		});
	}

	replaceContext(newContextStr: string, beside: boolean = true) {
		visualText.colorizeAnalyzer();
		if (beside) {
			vscode.window.showTextDocument(this.getUri(), { viewColumn: vscode.ViewColumn.Beside }).then(editor => {
				this.replaceContextLine(newContextStr, editor);
			});
		} else {
			vscode.window.showTextDocument(this.getUri()).then(editor => {
				this.replaceContextLine(newContextStr, editor);
			});
		}
	}

	replaceContextLine(newContextStr: string, editor: vscode.TextEditor) {
		const contextSel = this.findLineSelection(newContextStr);
		if (!contextSel.isEmpty) {
			const snippet = new vscode.SnippetString(newContextStr);
			editor.insertSnippet(snippet, contextSel);
		}
	}

	findLineSelection(_line: string): vscode.Selection {
		let contextSel = this.findLineStartsWith('@NODES');
		if (contextSel.isEmpty)
			contextSel = this.findLineStartsWith('@PATH');
		if (contextSel.isEmpty)
			contextSel = this.findLineStartsWith('@MULTI');
		return contextSel;
	}

	replaceContextLineInFile(newContextStr: string) {
		const contextSel = this.findLineSelection(newContextStr);
		const line = contextSel.start.line;
		this.replaceLineNumber(line, newContextStr);
		this.saveFileLines();
	}

	searchWord(editor: vscode.TextEditor, functionFlag: boolean = false) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			const cursorPosition = editor.selection.start;
			const wordRange = editor.document.getWordRangeAtPosition(cursorPosition);
			const highlight = editor.document.getText(wordRange);
			sequenceView.search(highlight, functionFlag);
		}
	}

	selectSequence(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			sequenceView.reveal(editor.document.fileName);
		}
	}

	passTree(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			sequenceView.passTree(editor.document.fileName);
		} else if (this.getFileType() == nlpFileType.TXXT) {
			const passNum = this.passNumberFromAna(editor.document.uri.fsPath);
			sequenceView.openTreeFile(passNum);
		}
	}

	openRuleMatchesText(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			sequenceView.openTreeFileFromPath(editor.document.fileName);
		} else if (this.getFileType() == nlpFileType.TREE) {
			const passNum = this.passNumberFromAna(editor.document.uri.fsPath);
			sequenceView.openRuleMatchFile(passNum);
		}
	}

	passNumberFromAna(filePath: string): number {
		return parseInt(filePath.substring(filePath.length - 8, filePath.length - 5));
	}

	openPassFile(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.TREE || this.getFileType() == nlpFileType.TXXT) {
			const passNum = this.passNumberFromAna(editor.document.uri.fsPath);
			const seqFile = new SequenceFile();
			seqFile.init();
			const passFileUri: vscode.Uri = seqFile.getUriByPassNumber(passNum);
			if (fs.existsSync(passFileUri.fsPath)) {
				visualText.colorizeAnalyzer();
				vscode.window.showTextDocument(passFileUri);
			}
			else
				vscode.window.showWarningMessage('No pass file ' + path.basename(passFileUri.fsPath));
		}
	}

	commentLines(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			const start = editor.selection.start;
			const end = editor.selection.end;
			let startLine = start.line;
			let newLineStr: string = '';
			let lastLineLength = 0;

			const lines = this.getSelectedLines(editor);
			if (lines.length) {
				let addingFlag: boolean = false;
				for (let line of lines) {
					// Use first line to determine adding or removing
					if (startLine == start.line) {
						addingFlag = line.charAt(0) == '#' ? false : true;
					}
					const commented: boolean = line.charAt(0) == '#' ? true : false;
					if (addingFlag && !commented && line.length) {
						line = '#' + line;
					} if (!addingFlag && commented) {
						line = line.substring(1);
					}
					if (newLineStr) {
						newLineStr = newLineStr + this.getSeparator();
					}
					newLineStr = newLineStr + line;
					lastLineLength = line.length;
					startLine++;
				}

				if (newLineStr.length) {
					const posStart = new vscode.Position(start.line, 0);
					const posEnd = new vscode.Position(end.line, lastLineLength + 1);
					const range = new vscode.Range(posStart, posEnd);

					// Escape backslashes before dollars so snippet parsing does not collapse
					// "\\" to "\" (#786).
					newLineStr = newLineStr.replace(/\\/g, '\\\\').replace(/\$/g, '\\$');
					const snippet = new vscode.SnippetString(newLineStr);
					editor.insertSnippet(snippet, range);
				}

			}
		}
	}

	reformatRule(editor: vscode.TextEditor, type: reformatType) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			const rulevars = this.findRuleText(editor);

			if (rulevars[0].length) {
				const formattedRule = this.formatRule(rulevars[0], type);
				const rang = new vscode.Selection(rulevars[1].start, rulevars[1].end);
				// A plain edit, not a snippet: a snippet turns "\$" into "$", "\}" into "}"
				// and "\\" into "\", and the analyzer no longer builds.
				editor.edit(edit => {
					edit.replace(rang, formattedRule);
				});
			}
		}
	}

	duplicateLine(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP || this.getFileType() == nlpFileType.DICT || this.getFileType() == nlpFileType.KBB) {
			const position = editor.selection.active;
			const lines = this.getLines(true);
			const line = lines[position.line];
			const posEnd = new vscode.Position(position.line + 1, 0);
			const rang = new vscode.Selection(posEnd, posEnd);
			// appendText escapes snippet metacharacters (\, $, }) so a literal "\\" is
			// preserved instead of collapsing to "\" (#974).
			const snippet = new vscode.SnippetString().appendText(line);
			editor.insertSnippet(snippet, rang);
			editor.selection = rang;
		}
	}

	findRuleText(editor: vscode.TextEditor): [string, vscode.Range, boolean, boolean] {
		let rulestr = '';
		const position = editor.selection.active;
		let lineStart = position.line;
		let charStart = position.character;
		let lineEnd = position.line;
		let charEnd = position.character;

		const lines = this.getLines(true);
		let line = lines[lineStart];
		let lastline = line;
		let arrowFlag = false;
		let atSignFlag = false;
		let pos = 0;

		while ((pos = line.search('<-')) < 0) {
			rulestr = line + rulestr;
			lastline = line;
			line = lines[--lineStart];
			arrowFlag = true;
		}
		rulestr = line + rulestr;
		if (lineStart < position.line)
			charStart = 0;
		else
			charStart = pos + 3;

		line = lines[lineEnd];
		let firsttime = true;
		while ((pos = line.search('@@')) < 0) {
			if (!firsttime)
				rulestr = rulestr + line;
			lastline = line;
			line = lines[++lineEnd];
			firsttime = false;
			atSignFlag = true;
		}
		rulestr += line;
		charEnd = pos + 2;

		charStart = 0;
		const posStart = new vscode.Position(lineStart, charStart);
		const posEnd = new vscode.Position(lineEnd, charEnd);
		const range = new vscode.Range(posStart, posEnd);

		if (rulestr.length == 0) {
			rulestr = lastline.substring(charStart, charEnd - charStart);
		}

		return [rulestr, range, arrowFlag, atSignFlag];
	}

	formatRule(ruleStr: string, type: reformatType = reformatType.NORMAL): string {
		// Delegates to the pure formatter engine (src/format/rulesRegion.ts) so the
		// manual reformat commands and the whole-document formatter share one
		// implementation. (#1065, #1077 fixes live there now.)
		return formatRuleText(ruleStr, type, this.getSeparator());
	}

	copyContext(editor: vscode.TextEditor) {
		this.setDocument(editor);
		if (this.getFileType() == nlpFileType.NLP) {
			sequenceView.replaceContext(editor.document.fileName);
		}
	}

	getContextLine(uri: vscode.Uri) {
		this.setFile(uri);
		let contextLine = '';
		for (const line of this.getLines()) {
			if (line.startsWith('@NODES') || line.startsWith('@PATH') || line.startsWith('@MULTI')) {
				contextLine = line;
				break;
			}
		}
		return contextLine;
	}
}
