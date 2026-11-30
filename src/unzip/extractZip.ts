// Safe zip extraction for the updater, built directly on yauzl.
//
// This replaces the extract-zip package, which is unmaintained (last release
// 2020) and has two open advisories with no fix: a zip can plant a symlink
// entry and then write a later entry *through* it, landing files outside the
// destination (GHSA-jmr9-qjv8-65gv, GHSA-7pqw-9j4j-h8q3). It was also the
// extractor that hung on large entries (#1073).
//
// The rules here are deliberately strict, because every archive the updater
// extracts is one of our own release assets and none of them contain anything
// exotic:
//   - symlink entries are refused outright (no release zip contains one);
//   - absolute paths, drive letters, NUL bytes and `..` segments are refused;
//   - every directory is checked with realpath after it is created, so even a
//     symlink that already exists under destDir cannot redirect a write;
//   - a file is never written through an existing symlink.
// Any violation rejects the whole extraction; the caller extracts into a
// temp dir and only moves things into place after a full success, so a
// refused archive leaves nothing behind.
//
// No vscode import: this module runs under plain Node in src/unzip/unzipTest.ts.

import * as fs from 'fs';
import * as path from 'path';
import * as yauzl from 'yauzl';

export class UnsafeZipEntryError extends Error {
    constructor(public readonly entryName: string, reason: string) {
        super('Refusing zip entry "' + entryName + '": ' + reason);
        this.name = 'UnsafeZipEntryError';
    }
}

const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFLNK = 0o120000;
const DEFAULT_FILE_MODE = 0o644;
const DEFAULT_DIR_MODE = 0o755;

// True when `target` is `root` itself or somewhere beneath it. Both must be
// absolute and already resolved.
function isWithin(root: string, target: string): boolean {
    const rel = path.relative(root, target);
    // Compare the first segment, not a prefix: "..hidden" is a legal name.
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

// Map an entry name to an absolute path under destDir, or throw if the name
// could escape it. Exported for the unit tests.
export function resolveEntryPath(destDir: string, entryName: string): string {
    if (entryName.includes('\0')) {
        throw new UnsafeZipEntryError(entryName, 'contains a NUL byte');
    }
    const name = entryName.replace(/\\/g, '/');
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
        throw new UnsafeZipEntryError(entryName, 'absolute path');
    }
    if (name.split('/').includes('..')) {
        throw new UnsafeZipEntryError(entryName, 'contains a ".." segment');
    }
    const root = path.resolve(destDir);
    const target = path.resolve(root, name);
    if (!isWithin(root, target)) {
        throw new UnsafeZipEntryError(entryName, 'resolves outside the destination');
    }
    return target;
}

// Create dir (and parents), then confirm its real location -- after any
// symlinks on the way -- is still under realRoot.
function makeDirWithin(realRoot: string, dir: string, entryName: string): void {
    fs.mkdirSync(dir, { recursive: true, mode: DEFAULT_DIR_MODE });
    if (!isWithin(realRoot, fs.realpathSync(dir))) {
        throw new UnsafeZipEntryError(entryName, 'a directory on its path is a link outside the destination');
    }
}

export function extractZip(zipPath: string, destDir: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        let realRoot: string;
        try {
            fs.mkdirSync(destDir, { recursive: true });
            realRoot = fs.realpathSync(destDir);
        } catch (err) {
            reject(err);
            return;
        }

        // decodeStrings makes yauzl decode names and run its own validation
        // as a first line of defence; strictFileNames=false turns backslashes
        // into slashes, so `..\x` is caught as `../x` rather than written as a
        // file literally named "..\x".
        yauzl.open(zipPath, { lazyEntries: true, autoClose: true, decodeStrings: true, validateEntrySizes: true, strictFileNames: false }, (openErr, zip) => {
            if (openErr || !zip) {
                reject(openErr || new Error('Could not open ' + zipPath));
                return;
            }

            let settled = false;
            const fail = (err: unknown) => {
                if (settled) return;
                settled = true;
                zip.close();
                reject(err);
            };

            zip.on('error', fail);
            zip.on('end', () => {
                if (settled) return;
                settled = true;
                resolve();
            });

            zip.on('entry', (entry: yauzl.Entry) => {
                if (settled) return;
                try {
                    const name = entry.fileName;
                    const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
                    const type = mode & S_IFMT;
                    if (type === S_IFLNK) {
                        throw new UnsafeZipEntryError(name, 'symlink entries are not allowed');
                    }
                    const target = resolveEntryPath(realRoot, name);

                    if (name.endsWith('/') || type === S_IFDIR) {
                        makeDirWithin(realRoot, target, name);
                        zip.readEntry();
                        return;
                    }

                    makeDirWithin(realRoot, path.dirname(target), name);
                    let existing: fs.Stats | undefined;
                    try { existing = fs.lstatSync(target); } catch { existing = undefined; }
                    if (existing?.isSymbolicLink()) {
                        throw new UnsafeZipEntryError(name, 'would write through an existing symlink');
                    }

                    zip.openReadStream(entry, (streamErr, readStream) => {
                        if (streamErr || !readStream) {
                            fail(streamErr || new Error('Could not read ' + name));
                            return;
                        }
                        const out = fs.createWriteStream(target, { mode: (mode & 0o777) || DEFAULT_FILE_MODE });
                        readStream.on('error', (err) => { out.destroy(); fail(err); });
                        out.on('error', fail);
                        // 'close', not 'finish': the handle must be released
                        // before the caller renames the file (Windows locks).
                        out.on('close', () => { if (!settled) zip.readEntry(); });
                        readStream.pipe(out);
                    });
                } catch (err) {
                    fail(err);
                }
            });

            zip.readEntry();
        });
    });
}
