import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  auditBundleTree, verifyFrontendDist, verifyPlatformBundles, writeSha256Sums,
} from './verify-desktop-bundle.mjs';

const cli = fileURLToPath(new URL('./verify-desktop-bundle.mjs', import.meta.url));
const utilities = String.raw`.w-60{width:15rem}.w-88 {width:22rem}.max-w-\[85\%\]{max-width:85%}`;

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zen desktop '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(path, data = 'binary') {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  return path;
}

function frontend(dir) {
  put(join(dir, 'index.html'), '<link rel="stylesheet" href="/assets/workbench.css">');
  return put(join(dir, 'assets/workbench.css'), utilities);
}

function installers(dir) {
  const exe = put(join(dir, 'nsis/Zen Workbench-setup.exe'), 'nsis');
  const msi = put(join(dir, 'msi/Zen Workbench.msi'), 'wix');
  return { exe, msi };
}

function mac(dir) {
  const dmg = put(join(dir, 'dmg/Zen Workbench.dmg'));
  const app = join(dir, 'macos/Zen Workbench.app');
  const sidecar = put(join(app, 'Contents/MacOS/zen-personal'));
  chmodSync(sidecar, 0o755);
  return { dmg, app, sidecar };
}

test('requires a nonempty frontend and actual shared UI utility rules in built CSS', (t) => {
  const dir = fixture(t);
  assert.throws(() => verifyFrontendDist(dir), /index\.html/);
  put(join(dir, 'index.html'), '<main></main>');
  assert.throws(() => verifyFrontendDist(dir), /assets|CSS/i);
  const css = frontend(dir);
  for (const bad of ['', '  ', '/* ' + utilities + ' */ .w-600{}', '.w-60{}.w-88{}']) {
    put(css, bad);
    assert.throws(() => verifyFrontendDist(dir), /css|utility/i);
  }
  put(css, utilities);
  verifyFrontendDist(dir);
  for (const html of [
    '<main></main>',
    '<link rel="preload" as="style" href="/assets/workbench.css">',
    '<!-- <link rel="stylesheet" href="/assets/workbench.css"> -->',
  ]) {
    put(join(dir, 'index.html'), html);
    assert.throws(() => verifyFrontendDist(dir), /stylesheet/i);
  }
  put(join(dir, 'index.html'), '<link href="./assets/workbench.css" rel="stylesheet">');
  verifyFrontendDist(dir);
  put(join(dir, 'assets/previous.css'), utilities);
  put(css, '.unrelated{}');
  assert.throws(() => verifyFrontendDist(dir), /utility/i);
  rmSync(css);
  assert.throws(() => verifyFrontendDist(dir), /workbench\.css/);
  frontend(dir);
  put(join(dir, 'index.html'), '');
  assert.throws(() => verifyFrontendDist(dir), /index\.html/);
});

test('recursively rejects weights, ORT, credentials and runtime files, regardless of case', (t) => {
  const dir = fixture(t);
  put(join(dir, 'Resources/data/readme.txt'));
  auditBundleTree(dir);
  for (const name of [
    'model.onnx', 'MODEL.SAFETENSORS', 'tokenizer.json', 'model.bin', 'onnxruntime.dll',
    'ONNXRUNTIME_PROVIDERS_SHARED.DLL', 'libonnxruntime.1.19.dylib',
    'libonnxruntime_providers_shared.so', 'libonnxruntime.so.1', 'workbench.json', '.env', '.env.local',
  ]) {
    const path = put(join(dir, 'Resources/data', name));
    assert.throws(() => auditBundleTree(dir), (err) => err.message.includes(name));
    rmSync(path);
  }
});

test('does not traverse symlinks or Windows junctions in a payload', (t) => {
  const dir = fixture(t);
  const tree = join(dir, 'bundle');
  mkdirSync(tree);
  symlinkSync(dir, join(tree, 'loop'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => auditBundleTree(tree), /link/i);
});

test('requires both nonempty Windows installers, audits loose files and writes sorted SHA-256 sums', (t) => {
  const bundleDir = fixture(t);
  const verify = () => verifyPlatformBundles({ bundleDir, platform: 'win32' });
  assert.throws(verify, /nsis/i);
  put(join(bundleDir, 'nsis/Zen Workbench-setup.exe'));
  assert.throws(verify, /msi/i);
  const { exe, msi } = installers(bundleDir);
  for (const path of [exe, msi]) {
    put(path, '');
    assert.throws(verify, /empty/i);
    installers(bundleDir);
  }
  const leak = put(join(bundleDir, 'nsis/payload/model.bin'));
  assert.throws(verify, /model\.bin/i);
  rmSync(leak);
  const files = verify();
  const out = join(bundleDir, 'sums/SHA256SUMS.txt');
  const expected = [exe, msi].map((file) =>
    createHash('sha256').update(readFileSync(file)).digest('hex') + '  ' + basename(file) + '\n'
  ).join('');
  writeSha256Sums(files, out);
  assert.equal(readFileSync(out, 'utf8'), expected);
  writeSha256Sums([...files].reverse(), out);
  assert.equal(readFileSync(out, 'utf8'), expected);
  assert.throws(() => writeSha256Sums([exe, exe], out), /duplicate/i);
  assert.throws(() => writeSha256Sums([exe, msi], msi), /overwrit/i);
  assert.equal(readFileSync(msi, 'utf8'), 'wix');
});

test('requires DMG, app and a nonempty executable personal engine and audits the whole app', (t) => {
  const bundleDir = fixture(t);
  const verify = () => verifyPlatformBundles({ bundleDir, platform: 'darwin' });
  assert.throws(verify, /dmg/i);
  put(join(bundleDir, 'dmg/Zen Workbench.dmg'));
  assert.throws(verify, { message: 'Missing macOS .app' });
  mkdirSync(join(bundleDir, 'macos'));
  assert.throws(verify, { message: 'Missing macOS .app' });
  const { dmg, app, sidecar } = mac(bundleDir);
  assert.deepEqual(verify(), [dmg]);
  put(app + '.zip');
  assert.deepEqual(verify(), [dmg, app + '.zip']);
  rmSync(sidecar);
  assert.throws(verify, /zen-personal/);
  put(sidecar, '');
  assert.throws(verify, /empty/i);
  put(sidecar);
  if (process.platform !== 'win32') {
    chmodSync(sidecar, 0o644);
    assert.throws(verify, /executable/i);
  }
  chmodSync(sidecar, 0o755);
  const secret = put(join(app, 'Contents/Resources/hidden/.env'));
  assert.throws(verify, /\.env/);
  rmSync(secret);
  assert.throws(() => verifyPlatformBundles({ bundleDir, platform: 'darwin', requireSigned: true }), /codesign/i);
  put(dmg, '');
  assert.throws(verify, /empty/i);
});

test('CLI validates the distribution and optional extracted payload before publishing any checksums', (t) => {
  const dir = fixture(t);
  const dist = join(dir, 'frontend');
  const bundle = join(dir, 'bundle');
  const sums = join(dir, 'dist-checksums/windows-SHA256SUMS.txt');
  const payload = join(dir, 'unpacked');
  const run = (...args) => spawnSync(process.execPath, [cli,
    '--dist-dir', dist, '--bundle-dir', bundle, '--checksums-out', sums, ...args,
  ], { encoding: 'utf8' });
  const win = ['--platform', 'win32', '--unpacked-dir', payload];
  installers(bundle);
  const leak = put(join(payload, 'libs/onnxruntime.dll'));
  assert.notEqual(run(...win).status, 0);
  frontend(dist);
  assert.notEqual(run('--platform', 'linux').status, 0);
  assert.notEqual(run(...win, '--require-signed').status, 0);
  const invalid = run(...win);
  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /onnxruntime\.dll/);
  assert.equal(existsSync(sums), false);
  rmSync(leak);
  const engine = put(join(dir, 'staged-engine'), 'verified bytes');
  win.push('--staged-sidecar', engine);
  assert.match(run(...win).stderr, /zen-personal/i);
  const installed = put(join(payload, 'app/zen-personal.exe'), 'wrong bytes');
  assert.match(run(...win).stderr, /SHA-256 mismatch/i);
  put(installed, 'verified bytes');
  const ok = run(...win);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(readFileSync(sums, 'utf8').trim().split('\n').length, 2);
});
