import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeFileSha256,
  parseSha256Sums,
  resolveHostTargetTriple,
  sidecarFilenameForTarget,
  stageLocalSidecar,
  stageReleaseSidecar,
  verifyStagedSidecar,
} from './stage-sidecar.mjs';

test('resolves supported target triples and platform sidecar filenames', () => {
  assert.equal(resolveHostTargetTriple('win32', 'x64'), 'x86_64-pc-windows-msvc');
  assert.equal(resolveHostTargetTriple('win32', 'arm64'), 'aarch64-pc-windows-msvc');
  assert.equal(resolveHostTargetTriple('darwin', 'arm64'), 'aarch64-apple-darwin');
  assert.equal(resolveHostTargetTriple('darwin', 'x64'), 'x86_64-apple-darwin');
  assert.throws(() => resolveHostTargetTriple('freebsd', 'x64'));

  assert.equal(
    sidecarFilenameForTarget('x86_64-pc-windows-msvc'),
    'zen-personal-x86_64-pc-windows-msvc.exe'
  );
  assert.equal(
    sidecarFilenameForTarget('aarch64-apple-darwin'),
    'zen-personal-aarch64-apple-darwin'
  );
});

test('parses SHA256SUMS.txt accurately and rejects malformed entries', () => {
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);
  const parsed = parseSha256Sums(
    `${digestA}  zen-personal-x86_64-pc-windows-msvc.exe\n` +
      `${digestB} *zen-personal-aarch64-apple-darwin\n` +
      `# comment\n\n`
  );
  assert.equal(parsed.get('zen-personal-x86_64-pc-windows-msvc.exe'), digestA);
  assert.equal(parsed.get('zen-personal-aarch64-apple-darwin'), digestB);
  assert.throws(() => parseSha256Sums('not-a-valid-line'));
});

test('stages local sidecar atomically, writes manifest, and fails closed on tampering during verify', () => {
  const root = mkdtempSync(join(tmpdir(), 'zen-stage-test-'));
  try {
    const fakeBinDir = join(root, 'src-bin');
    const outDir = join(root, 'out-binaries');
    mkdirSync(fakeBinDir, { recursive: true });
    const srcBin = join(fakeBinDir, 'zen-personal.exe');
    const payload = Buffer.from('fake-zen-personal-binary-v0.34.0');
    writeFileSync(srcBin, payload);

    const expectedSha = createHash('sha256').update(payload).digest('hex');
    const manifest = stageLocalSidecar({
      binPath: srcBin,
      target: 'x86_64-pc-windows-msvc',
      outDir,
      version: '0.34.0-local',
    });

    assert.equal(manifest.binary_sha256, expectedSha);
    assert.equal(manifest.binary_filename, 'zen-personal-x86_64-pc-windows-msvc.exe');
    assert.equal(computeFileSha256(join(outDir, manifest.binary_filename)), expectedSha);

    // Verify succeeds when intact
    const verified = verifyStagedSidecar({ outDir, target: 'x86_64-pc-windows-msvc' });
    assert.equal(verified.binary_sha256, expectedSha);

    // Verify fails closed on target mismatch
    assert.throws(
      () => verifyStagedSidecar({ outDir, target: 'aarch64-apple-darwin' }),
      /target mismatch/i
    );

    // Verify fails closed on tampered binary
    writeFileSync(join(outDir, manifest.binary_filename), Buffer.from('tampered!'));
    assert.throws(
      () => verifyStagedSidecar({ outDir, target: 'x86_64-pc-windows-msvc' }),
      /SHA-256 mismatch/i
    );

    // Manifest JSON remained valid
    const rawManifest = JSON.parse(readFileSync(join(outDir, '.staged-manifest.json'), 'utf8'));
    assert.equal(rawManifest.version, '0.34.0-local');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const target = 'aarch64-apple-darwin';
const asset = 'zen-personal-aarch64-apple-darwin';
const payload = Buffer.from('test release');
const sha = createHash('sha256').update(payload).digest('hex');
const release = { repo: 'owner/zen-agent', version: 'v0.34.0', target };

function temporaryDirectory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zen-stage-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('rejects unsupported targets, ambiguous checksums and missing or empty files', (t) => {
  const outDir = temporaryDirectory(t);
  assert.throws(() => sidecarFilenameForTarget('../unknown'));
  assert.throws(() => parseSha256Sums(sha + '  a\n' + sha + ' *a'));
  assert.throws(() => parseSha256Sums('g'.repeat(64) + '  a'));
  const binPath = join(outDir, 'empty');
  assert.throws(() => stageLocalSidecar({ binPath, outDir, target }));
  writeFileSync(binPath, '');
  assert.throws(() => stageLocalSidecar({ binPath, outDir, target }), /empty/i);
  assert.deepEqual(readdirSync(outDir), ['empty']);
});

test('downloads release checksums and binary with optional authorization', async (t) => {
  const outDir = temporaryDirectory(t);
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer test-token');
    return new Response(url.endsWith('SHA256SUMS.txt') ? sha.toUpperCase() + ' *' + asset : payload);
  });
  const manifest = await stageReleaseSidecar({ ...release, outDir, token: 'test-token' });
  const base = 'https://github.com/owner/zen-agent/releases/download/v0.34.0/';
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), [base + 'SHA256SUMS.txt', base + asset]);
  assert.equal(manifest.source, 'release');
  assert.equal(manifest.version, release.version);
  assert.equal(manifest.binary_sha256, sha);
  assert.equal(manifest.schema_version, 'zen.desktop.staged-sidecar/v1');
  assert.equal(JSON.stringify(manifest).includes('test-token'), false);
  assert.deepEqual(verifyStagedSidecar({ outDir, target }), manifest);
  if (process.platform !== 'win32') assert.equal(statSync(join(outDir, asset)).mode & 0o777, 0o755);
});

test('failed release verification preserves a previous installation and removes temporary files', async (t) => {
  const root = temporaryDirectory(t);
  const outDir = join(root, 'out');
  const binPath = join(root, 'zen-personal');
  writeFileSync(binPath, 'previous build');
  const previous = stageLocalSidecar({ binPath, target, outDir });
  const checksumsFile = join(root, 'SHA256SUMS.txt');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('corrupt'));
  const options = { ...release, outDir, checksumsFile };
  writeFileSync(checksumsFile, sha + '  other');
  await assert.rejects(stageReleaseSidecar(options), /checksum/i);
  assert.equal(fetch.mock.callCount(), 0);
  writeFileSync(checksumsFile, sha + '  ' + asset);
  await assert.rejects(stageReleaseSidecar(options), /SHA-256 mismatch/i);
  assert.equal(fetch.mock.callCount(), 1);
  fetch.mock.mockImplementation(async () => new Response('missing', { status: 404 }));
  await assert.rejects(stageReleaseSidecar(options), /404/);
  assert.deepEqual(readdirSync(outDir).sort(), ['.staged-manifest.json', asset]);
  assert.deepEqual(verifyStagedSidecar({ target, outDir }), previous);
});

test('CLI resolves local build from zen-agent-dir and rejects altered manifest metadata', (t) => {
  const root = temporaryDirectory(t);
  const buildDir = join(root, 'target', 'release');
  mkdirSync(buildDir, { recursive: true });
  writeFileSync(join(buildDir, 'zen-personal'), payload);
  const outDir = join(root, 'out');
  const cli = fileURLToPath(new URL('./stage-sidecar.mjs', import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [
    cli, '--target', target, '--out-dir', outDir, ...args,
  ], { stdio: 'pipe' });
  run('--source', 'local', '--zen-agent-dir', root, '--version', 'v1');
  run('--verify');
  run('--verify', '--version', 'v1');
  assert.throws(() => run('--verify', '--version', 'v2'), /version mismatch/i);
  const manifest = verifyStagedSidecar({ target, outDir });
  assert.equal(manifest.source, 'local');
  assert.equal(manifest.binary_sha256, sha);
  for (const patch of [{ schema_version: 'old' }, { binary_filename: '../target/release/zen-personal' }]) {
    writeFileSync(join(outDir, '.staged-manifest.json'), JSON.stringify({ ...manifest, ...patch }));
    assert.throws(() => run('--verify'));
  }
});

test('CLI still performs verification when invoked through a linked directory', (t) => {
  const root = temporaryDirectory(t);
  const scripts = join(root, 'scripts');
  const link = join(root, 'linked');
  mkdirSync(scripts);
  copyFileSync(new URL('./stage-sidecar.mjs', import.meta.url), join(scripts, 'stage-sidecar.mjs'));
  symlinkSync(scripts, link, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => execFileSync(process.execPath, [
    join(link, 'stage-sidecar.mjs'), '--verify', '--out-dir', root, '--target', target,
  ], { stdio: 'pipe' }), /\.staged-manifest\.json/);
});
