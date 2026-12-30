import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { computeFileSha256 } from './stage-sidecar.mjs';

const desktop = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
const forbidden = [
  /\.(onnx|onnx_data|safetensors|gguf)$/i,
  /^(tokenizer\.json|model\.bin|workbench\.json|\.env(?:\..*)?)$/i,
  /^onnxruntime.*\.dll$/i,
  /^libonnxruntime.*(?:\.dylib|\.so.*)$/i,
  /^mock_sidecar(?:\.exe)?$/i,
];

function requireFile(path) {
  const stat = lstatSync(path);
  if (!stat.isFile() || !stat.size) throw new Error('Expected a non-empty file: ' + path);
  return stat;
}

function matches(dir, extension) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.toLowerCase().endsWith(extension))
    .sort().map((name) => join(dir, name));
}

export function auditBundleTree(dir) {
  const files = [];
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected an unlinked payload directory: ' + dir);
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (forbidden.some((pattern) => pattern.test(name))) throw new Error('Forbidden bundle payload: ' + path);
    const stat = lstatSync(path);
    if (stat.isDirectory()) files.push(...auditBundleTree(path));
    else if (stat.isFile()) files.push(path);
    else throw new Error('Link or special file in bundle: ' + path);
  }
  return files;
}

export function verifyFrontendDist(distDir) {
  const index = join(distDir, 'index.html');
  requireFile(index);
  auditBundleTree(distDir);
  const assets = join(distDir, 'assets');
  // Only Vite's actual stylesheet links count, never preloads or stale files.
  const html = readFileSync(index, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const files = [];
  for (const [link] of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\srel\s*=\s*["']stylesheet["']/i.test(link)) continue;
    const href = link.match(/\shref\s*=\s*["'](?:\.?\/)?assets\/([^/\\:"']+\.css)["']/i);
    if (!href) throw new Error('Invalid frontend CSS stylesheet link');
    files.push(join(assets, href[1]));
  }
  if (!files.length) throw new Error('Missing frontend CSS stylesheet link in ' + index);
  const css = files.map((path) => {
    requireFile(path);
    return readFileSync(path, 'utf8');
  }).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+\{/g, '{');
  // Sidebar, inspector and chat bubbles come from packages/ui, not the desktop shell.
  for (const selector of ['.w-60', '.w-88', String.raw`.max-w-\[85\%\]`]) {
    if (!css.includes(selector + '{')) {
      throw new Error('Missing shared UI CSS utility: ' + selector);
    }
  }
}

function artifacts(bundleDir, folder, extension) {
  const paths = matches(join(bundleDir, folder), extension);
  if (!paths.length) throw new Error('Missing ' + folder + ' artifact: *' + extension);
  for (const path of paths) requireFile(path);
  return paths;
}

export function verifyPlatformBundles({ bundleDir, platform = process.platform, requireSigned = false }) {
  if (!['win32', 'darwin'].includes(platform)) throw new Error('Unsupported platform: ' + platform);
  if (requireSigned && platform !== 'darwin') throw new Error('--require-signed requires macOS');
  auditBundleTree(bundleDir);
  if (platform === 'win32') {
    return [...artifacts(bundleDir, 'nsis', '.exe'), ...artifacts(bundleDir, 'msi', '.msi')];
  }

  const files = artifacts(bundleDir, 'dmg', '.dmg');
  const apps = matches(join(bundleDir, 'macos'), '.app');
  if (!apps.length) throw new Error('Missing macOS .app');
  for (const app of apps) {
    const sidecar = join(app, 'Contents/MacOS/zen-personal');
    const stat = requireFile(sidecar);
    if (process.platform !== 'win32' && !(stat.mode & 0o111)) {
      throw new Error('Sidecar is not executable: ' + sidecar);
    }
    if (requireSigned) {
      execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
      execFileSync('codesign', ['--verify', '--strict', sidecar]);
    }
    // CI archives the app with ditto to preserve modes and the signing envelope.
    const archive = app + '.zip';
    if (existsSync(archive)) {
      requireFile(archive);
      files.push(archive);
    }
  }
  return files;
}

export function writeSha256Sums(files, out) {
  const names = new Set();
  if (!files.length) throw new Error('No artifacts to hash');
  const lines = files.map((file) => {
    requireFile(file);
    const name = basename(file);
    if (names.has(name)) throw new Error('Duplicate artifact: ' + name);
    if (/[\r\n\\]/.test(name)) throw new Error('Invalid checksum filename: ' + name);
    if (resolve(file) === resolve(out) || (existsSync(out) && realpathSync(file) === realpathSync(out))) {
      throw new Error('Cannot overwrite installer with checksums');
    }
    names.add(name);
    return { name, digest: computeFileSha256(file) };
  });
  lines.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = mkdtempSync(join(dirname(out), '.checksums-'));
  try {
    const path = join(tmp, 'sums');
    writeFileSync(path, lines.map(({ name, digest }) => digest + '  ' + name + '\n').join(''));
    renameSync(path, out);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  const string = { type: 'string' };
  const { values } = parseArgs({
    options: {
      platform: string, 'dist-dir': string, 'bundle-dir': string, 'checksums-out': string,
      'staged-sidecar': string,
      'unpacked-dir': { type: 'string', multiple: true }, 'require-signed': { type: 'boolean' },
    },
  });
  const bundleDir = values['bundle-dir'] ?? join(desktop, 'src-tauri/target/release/bundle');
  const checksums = values['checksums-out'] ?? join(bundleDir, 'SHA256SUMS.txt');
  verifyFrontendDist(values['dist-dir'] ?? join(desktop, 'dist'));
  // Installer containers are opaque. Inspect their extracted payloads separately.
  const unpacked = values['unpacked-dir'] ?? [];
  const staged = values['staged-sidecar'];
  if (staged && !unpacked.length) throw new Error('--staged-sidecar needs --unpacked-dir');
  if (staged) requireFile(staged);
  for (const dir of unpacked) {
    const payload = auditBundleTree(dir);
    if (staged) {
      const engines = payload.filter((file) => /^zen-personal(?:\.exe)?$/i.test(basename(file)));
      if (engines.length !== 1) throw new Error('Expected one zen-personal in ' + dir);
      if (computeFileSha256(engines[0]) !== computeFileSha256(staged)) {
        throw new Error('Sidecar SHA-256 mismatch in ' + dir);
      }
    }
  }
  const files = verifyPlatformBundles({
    bundleDir, platform: values.platform, requireSigned: values['require-signed'],
  });
  writeSha256Sums(files, checksums);
  console.log(JSON.stringify({ files, checksums, unpacked }, null, 2));
}

const entry = process.argv[1];
if (import.meta.main ?? (entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url)))) {
  try {
    main();
  } catch (error) {
    console.error('verify-desktop-bundle: ' + error.message);
    process.exitCode = 1;
  }
}
