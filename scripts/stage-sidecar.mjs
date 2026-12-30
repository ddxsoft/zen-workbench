import { createHash } from 'node:crypto';
import {
  chmodSync, closeSync, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const targets = new Map([
  ['win32-x64', 'x86_64-pc-windows-msvc'],
  ['win32-arm64', 'aarch64-pc-windows-msvc'],
  ['darwin-arm64', 'aarch64-apple-darwin'],
  ['darwin-x64', 'x86_64-apple-darwin'],
]);
export const SUPPORTED_TARGETS = Object.freeze([...targets.values()]);
const schema = 'zen.desktop.staged-sidecar/v1';
const manifestName = '.staged-manifest.json';
const defaultOutDir = fileURLToPath(new URL('../apps/desktop/src-tauri/binaries/', import.meta.url));

export function resolveHostTargetTriple(platform = process.platform, arch = process.arch) {
  const target = targets.get(`${platform}-${arch}`);
  if (!target) throw new Error(`Unsupported host ${platform}/${arch}. Specify --target.`);
  return target;
}

function extension(target) {
  return target.endsWith('-windows-msvc') ? '.exe' : '';
}

export function sidecarFilenameForTarget(target) {
  if (!SUPPORTED_TARGETS.includes(target)) throw new Error(`Unsupported target: ${target}`);
  return `zen-personal-${target}${extension(target)}`;
}

export function computeFileSha256(filePath) {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = openSync(filePath, 'r');
  try {
    let bytes;
    while ((bytes = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, bytes));
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

export function parseSha256Sums(text) {
  const sums = new Map();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const match = /^([a-f\d]{64})[ \t]+\*?([^\s*]+)$/i.exec(line);
    if (!match) throw new Error(`Malformed checksum at line ${index + 1}`);
    const [, digest, filename] = match;
    if (sums.has(filename)) throw new Error(`Duplicate checksum for ${filename}`);
    sums.set(filename, digest.toLowerCase());
  }
  return sums;
}

function binaryDigest(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || !stat.size) throw new Error(`Expected a non-empty binary: ${path}`);
  return computeFileSha256(path);
}

function prepare(outDir, filename) {
  mkdirSync(outDir, { recursive: true });
  // Keep both temporary files on the destination filesystem for atomic renames.
  const dir = mkdtempSync(join(outDir, `.tmp.${process.pid}.`));
  return { dir, binary: join(dir, filename) };
}

function publish(temp, outDir, target, source, version, expected) {
  const filename = sidecarFilenameForTarget(target);
  const digest = binaryDigest(temp.binary);
  if (digest !== expected) throw new Error(`SHA-256 mismatch for ${filename}`);
  if (!extension(target)) chmodSync(temp.binary, 0o755);
  const manifest = {
    schema_version: schema,
    source,
    version,
    target,
    binary_filename: filename,
    binary_sha256: digest,
    staged_at: new Date().toISOString(),
  };
  const stagedManifest = join(temp.dir, manifestName);
  writeFileSync(stagedManifest, JSON.stringify(manifest, null, 2) + '\n');
  renameSync(temp.binary, join(outDir, filename));
  // Publish the manifest last. An interrupted update must fail verification.
  renameSync(stagedManifest, join(outDir, manifestName));
  return manifest;
}

export function stageLocalSidecar({ binPath, zenAgentDir, target, outDir, version = 'local' }) {
  const filename = sidecarFilenameForTarget(target);
  if (!binPath && !zenAgentDir) throw new Error('Provide --bin or --zen-agent-dir');
  const src = binPath ?? join(zenAgentDir, 'target', 'release', 'zen-personal' + extension(target));
  const expected = binaryDigest(src);
  const temp = prepare(outDir, filename);
  try {
    copyFileSync(src, temp.binary);
    return publish(temp, outDir, target, 'local', version, expected);
  } finally {
    rmSync(temp.dir, { recursive: true, force: true });
  }
}

export async function stageReleaseSidecar({ repo, version, target, outDir, checksumsFile, token }) {
  const filename = sidecarFilenameForTarget(target);
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) {
    throw new Error('Provide --repo owner/repository');
  }
  if (!version?.trim() || version === '.' || version === '..') throw new Error('Provide --version');
  const base = `https://github.com/${repo}/releases/download/${encodeURIComponent(version)}/`;
  async function download(asset) {
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    const response = await fetch(base + asset, { headers });
    if (!response.ok || !response.body) {
      throw new Error(`Cannot download ${asset}: HTTP ${response.status}`);
    }
    return response;
  }

  const text = checksumsFile
    ? readFileSync(checksumsFile, 'utf8')
    : await (await download('SHA256SUMS.txt')).text();
  const expected = parseSha256Sums(text).get(filename);
  if (!expected) throw new Error(`Missing checksum for ${filename}`);
  const temp = prepare(outDir, filename);
  try {
    const response = await download(filename);
    await pipeline(response.body, createWriteStream(temp.binary, { flags: 'wx' }));
    return publish(temp, outDir, target, 'release', version, expected);
  } finally {
    rmSync(temp.dir, { recursive: true, force: true });
  }
}

export function verifyStagedSidecar({ outDir, target, version }) {
  const filename = sidecarFilenameForTarget(target);
  const manifest = JSON.parse(readFileSync(join(outDir, manifestName), 'utf8'));
  if (manifest?.schema_version !== schema) throw new Error('Invalid sidecar manifest schema');
  if (manifest.target !== target) throw new Error(`Target mismatch: expected ${target}`);
  if (version !== undefined && manifest.version !== version) {
    throw new Error(`Version mismatch: expected ${version}`);
  }
  if (manifest.binary_filename !== filename) throw new Error('Invalid sidecar filename');
  if (binaryDigest(join(outDir, filename)) !== manifest.binary_sha256) {
    throw new Error(`SHA-256 mismatch for ${filename}`);
  }
  return manifest;
}

async function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({
    options: {
      source: string, verify: { type: 'boolean' }, target: string,
      'zen-agent-dir': string, bin: string, repo: string, version: string,
      'checksums-file': string, 'out-dir': string,
    },
  });
  const options = {
    target: values.target ?? resolveHostTargetTriple(),
    outDir: values['out-dir'] ?? defaultOutDir,
    version: values.version,
  };
  if (values.verify) return verifyStagedSidecar(options);
  if (values.source === 'local') {
    return stageLocalSidecar({ ...options, binPath: values.bin, zenAgentDir: values['zen-agent-dir'] });
  }
  if (values.source === 'release') {
    return stageReleaseSidecar({
      ...options,
      repo: values.repo,
      checksumsFile: values['checksums-file'],
      token: process.env.ZEN_AGENT_RELEASE_TOKEN,
    });
  }
  throw new Error('Specify --source local, --source release, or --verify');
}

// Older Node 22 releases lack import.meta.main. Resolve junctions and symlinks
// so a linked checkout cannot silently skip --verify.
const entry = process.argv[1];
const isMainModule = import.meta.main ?? (
  entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
);
if (isMainModule) {
  try {
    console.log(JSON.stringify(await main(), null, 2));
  } catch (error) {
    console.error(`stage-sidecar: ${error.message}`);
    process.exitCode = 1;
  }
}
