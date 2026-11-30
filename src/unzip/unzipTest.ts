// Tests for the updater's zip extractor (src/unzip/extractZip.ts).
//
// Runs with plain Node, mirroring src/trace/traceTest.ts. Compiled via
// tsconfig.unzip.json and run by `npm run test:unzip`. Exits non-zero on any
// failed assertion.
//
// The hostile archives are built byte by byte by a tiny writer below, because
// no normal zip tool will produce a `../` entry or a symlink followed by a
// write through it -- which are exactly the cases that matter.

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractZip, resolveEntryPath, UnsafeZipEntryError } from './extractZip';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail?: string): void {
    if (cond) {
        passed++;
    } else {
        failed++;
        console.error(`  FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
    }
}
function eq<T>(name: string, actual: T, expected: T): void {
    check(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

// ---- minimal zip writer (stored, no compression) ---------------------------

interface ZipEntrySpec {
    name: string;
    data?: string | Buffer;
    // Unix mode including the file type bits, e.g. 0o100755 or 0o120777.
    // When set, the entry is marked "made by Unix" so the mode is honoured.
    mode?: number;
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();

function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function buildZip(entries: ZipEntrySpec[]): Buffer {
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    for (const e of entries) {
        const name = Buffer.from(e.name, 'utf8');
        const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
        const crc = crc32(data);

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);           // version needed
        local.writeUInt16LE(0x0800, 6);       // flags: UTF-8 names
        local.writeUInt16LE(0, 8);            // method: stored
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(name.length, 26);
        locals.push(local, name, data);

        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(e.mode !== undefined ? (3 << 8) | 20 : 20, 4); // made by
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(0, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(data.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(e.mode !== undefined ? (e.mode << 16) >>> 0 : 0, 38);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, name);

        offset += local.length + name.length + data.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

// ---- helpers ----------------------------------------------------------------

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'nlp-unzip-test-'));
let caseNum = 0;

// Each case gets its own sandbox: <sandbox>/dest is the extraction target and
// <sandbox> itself is "outside", where an escaping entry would land.
function sandbox(): { root: string; dest: string; zip: string } {
    const root = path.join(scratch, 'case' + (++caseNum));
    const dest = path.join(root, 'dest');
    fs.mkdirSync(dest, { recursive: true });
    return { root, dest, zip: path.join(root, 'test.zip') };
}

async function expectRefused(name: string, entries: ZipEntrySpec[], mustNotExist: (root: string) => string[]): Promise<void> {
    const box = sandbox();
    fs.writeFileSync(box.zip, buildZip(entries));
    let error: unknown;
    try {
        await extractZip(box.zip, box.dest);
    } catch (err) {
        error = err;
    }
    check(`${name}: extraction rejects`, error !== undefined);
    for (const p of mustNotExist(box.root)) {
        check(`${name}: nothing written at ${path.relative(box.root, p)}`, !fs.existsSync(p));
    }
}

// ---- resolveEntryPath -----------------------------------------------------

function throwsUnsafe(fn: () => unknown): boolean {
    try { fn(); return false; } catch (err) { return err instanceof UnsafeZipEntryError; }
}

{
    const dest = path.resolve(scratch, 'resolve');
    eq('resolve: plain file', resolveEntryPath(dest, 'a.txt'), path.join(dest, 'a.txt'));
    eq('resolve: nested file', resolveEntryPath(dest, 'lib/x/y.so'), path.join(dest, 'lib', 'x', 'y.so'));
    eq('resolve: directory entry', resolveEntryPath(dest, 'lib/'), path.join(dest, 'lib'));
    eq('resolve: harmless dot segment', resolveEntryPath(dest, './a/./b.txt'), path.join(dest, 'a', 'b.txt'));
    check('resolve: names merely starting with dots are fine', !throwsUnsafe(() => resolveEntryPath(dest, '..hidden/...txt')));
    check('resolve: rejects ../', throwsUnsafe(() => resolveEntryPath(dest, '../evil.txt')));
    check('resolve: rejects nested ..', throwsUnsafe(() => resolveEntryPath(dest, 'a/../../evil.txt')));
    check('resolve: rejects .. even when it stays inside', throwsUnsafe(() => resolveEntryPath(dest, 'a/../b.txt')));
    check('resolve: rejects backslash ..', throwsUnsafe(() => resolveEntryPath(dest, '..\\evil.txt')));
    check('resolve: rejects absolute posix', throwsUnsafe(() => resolveEntryPath(dest, '/etc/evil')));
    check('resolve: rejects drive letter', throwsUnsafe(() => resolveEntryPath(dest, 'C:/evil.txt')));
    check('resolve: rejects drive-relative', throwsUnsafe(() => resolveEntryPath(dest, 'C:evil.txt')));
    check('resolve: rejects NUL', throwsUnsafe(() => resolveEntryPath(dest, 'a\0b')));
}

// ---- extraction -------------------------------------------------------------

async function run(): Promise<void> {
    // A well-formed archive extracts completely and byte for byte.
    {
        const box = sandbox();
        const big = Buffer.alloc(5 * 1024 * 1024);
        for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff;
        fs.writeFileSync(box.zip, buildZip([
            { name: 'readme.txt', data: 'hello' },
            { name: 'lib/' },
            { name: 'lib/deep/nested.txt', data: 'nested' },
            { name: 'bin/nlp.exe', data: 'binary', mode: 0o100755 },
            { name: 'big.bin', data: big },
        ]));
        await extractZip(box.zip, box.dest);
        eq('ok: top-level file', fs.readFileSync(path.join(box.dest, 'readme.txt'), 'utf8'), 'hello');
        check('ok: directory entry created', fs.statSync(path.join(box.dest, 'lib')).isDirectory());
        eq('ok: parents created for nested file', fs.readFileSync(path.join(box.dest, 'lib', 'deep', 'nested.txt'), 'utf8'), 'nested');
        check('ok: 5 MB file intact', fs.readFileSync(path.join(box.dest, 'big.bin')).equals(big));
        if (process.platform !== 'win32') {
            const mode = fs.statSync(path.join(box.dest, 'bin', 'nlp.exe')).mode & 0o777;
            check('ok: executable bit preserved', (mode & 0o100) !== 0, 'mode ' + mode.toString(8));
        }
        // The caller renames out of the temp dir right after extraction; that
        // fails on Windows if a handle is still open.
        const moved = path.join(box.root, 'moved.bin');
        fs.renameSync(path.join(box.dest, 'big.bin'), moved);
        check('ok: extracted file can be renamed immediately', fs.existsSync(moved));
    }

    // An empty archive is fine.
    {
        const box = sandbox();
        fs.writeFileSync(box.zip, buildZip([]));
        await extractZip(box.zip, box.dest);
        eq('empty: nothing extracted', fs.readdirSync(box.dest).length, 0);
    }

    // Zip slip: entries that climb out of the destination.
    await expectRefused('dot-dot', [{ name: '../evil.txt', data: 'x' }], (r) => [path.join(r, 'evil.txt')]);
    await expectRefused('nested dot-dot', [{ name: 'a/../../evil.txt', data: 'x' }], (r) => [path.join(r, 'evil.txt')]);
    await expectRefused('backslash dot-dot', [{ name: '..\\evil.txt', data: 'x' }], (r) => [path.join(r, 'evil.txt')]);
    await expectRefused('absolute path', [{ name: '/evil.txt', data: 'x' }], () => []);
    await expectRefused('drive letter', [{ name: 'C:/evil.txt', data: 'x' }], () => []);

    // The advisory itself: a symlink entry pointing outside, then a file
    // written through it.
    await expectRefused('symlink escape', [
        { name: 'link', data: '..', mode: 0o120777 },
        { name: 'link/evil.txt', data: 'x' },
    ], (r) => [path.join(r, 'evil.txt'), path.join(r, 'dest', 'link')]);
    await expectRefused('absolute symlink', [
        { name: 'link', data: os.tmpdir(), mode: 0o120777 },
    ], (r) => [path.join(r, 'dest', 'link')]);

    // A symlink already sitting under destDir must not redirect writes either.
    // (Creating symlinks needs privileges on Windows, so skip it there if
    // the OS refuses.)
    {
        const box = sandbox();
        const outside = path.join(box.root, 'outside');
        fs.mkdirSync(outside);
        let linked = true;
        try {
            fs.symlinkSync(outside, path.join(box.dest, 'pre'), 'junction');
        } catch {
            linked = false;
        }
        if (linked) {
            fs.writeFileSync(box.zip, buildZip([{ name: 'pre/evil.txt', data: 'x' }]));
            let error: unknown;
            try { await extractZip(box.zip, box.dest); } catch (err) { error = err; }
            check('pre-existing link: rejects', error instanceof UnsafeZipEntryError);
            check('pre-existing link: nothing written outside', !fs.existsSync(path.join(outside, 'evil.txt')));
        }
    }

    // Garbage in, rejection out -- never a hang.
    {
        const box = sandbox();
        fs.writeFileSync(box.zip, Buffer.from('this is not a zip file at all'));
        let error: unknown;
        try { await extractZip(box.zip, box.dest); } catch (err) { error = err; }
        check('corrupt: rejects', error !== undefined);
    }
}

run()
    .catch((err) => {
        failed++;
        console.error('  FAIL: unexpected error', err);
    })
    .finally(() => {
        fs.rmSync(scratch, { recursive: true, force: true });
        console.log(`\nunzip tests: ${passed} passed, ${failed} failed`);
        if (failed > 0) process.exit(1);
    });
