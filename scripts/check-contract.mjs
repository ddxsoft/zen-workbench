import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const localContractPath = resolve(rootDir, 'contracts/workbench-v1.openapi.json');

if (!existsSync(localContractPath)) {
  console.error(`Missing contract file: ${localContractPath}`);
  process.exit(1);
}

const raw = readFileSync(localContractPath, 'utf8');
const doc = JSON.parse(raw);

if (doc.openapi !== '3.1.0') {
  console.error(`Expected OpenAPI 3.1.0, got ${doc.openapi}`);
  process.exit(1);
}
if (doc.info?.['x-schema-version'] !== 'zen.workbench/v1') {
  console.error(`Unexpected x-schema-version: ${doc.info?.['x-schema-version']}`);
  process.exit(1);
}

const paths = Object.entries(doc.paths ?? {});
let opCount = 0;
for (const [, item] of paths) {
  for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
    if (item && typeof item === 'object' && method in item) {
      opCount += 1;
    }
  }
}

if (paths.length !== 55 || opCount !== 63) {
  console.error(`Expected 55 paths / 63 operations, got ${paths.length} paths / ${opCount} operations`);
  process.exit(1);
}

const schemas = doc.components?.schemas ?? {};
for (const requiredSchema of ['WorkbenchErrorEnvelope', 'WorkbenchEventEnvelope', 'StopDirectiveCategory', 'WakeupDisposition', 'SessionContext']) {
  if (!(requiredSchema in schemas)) {
    console.error(`Missing required schema: ${requiredSchema}`);
    process.exit(1);
  }
}

const context = doc.paths['/api/workbench/v1/sessions/{id}/context']?.get;
const features = schemas.CapabilitiesResponse?.properties?.features;
if (context?.operationId !== 'getSessionContext' ||
    context.responses?.['200']?.content?.['application/json']?.schema?.$ref !== '#/components/schemas/SessionContext' ||
    features?.properties?.session_context_read?.type !== 'boolean' ||
    features.required?.includes('session_context_read')) {
  console.error('Expected session context GET and optional read capability');
  process.exit(1);
}

const lowered = raw.toLowerCase();
for (const forbidden of ['tyagent-os', 'animation-agent', 'storyboard']) {
  if (lowered.includes(forbidden)) {
    console.error(`Contract violates Zen independence red line: contains ${forbidden}`);
    process.exit(1);
  }
}

const normalizeLf = (text) => text.replace(/\r\n/g, '\n');
const sha256 = (text) => createHash('sha256').update(normalizeLf(text), 'utf8').digest('hex');
const localHash = sha256(raw);

const siblingCandidates = [
  resolve(rootDir, '../zen-agent/docs/contracts/workbench-v1.openapi.json'),
  resolve(rootDir, '../zen-agent/.worktrees/v0.34.0-remote-mcp-write/docs/contracts/workbench-v1.openapi.json'),
];

const siblingPath = siblingCandidates.find((candidate) => existsSync(candidate));
if (siblingPath) {
  const siblingHash = sha256(readFileSync(siblingPath, 'utf8'));
  if (siblingHash !== localHash) {
    console.error(
      `Contract SHA-256 mismatch!\n  local:   ${localHash} (${localContractPath})\n  sibling: ${siblingHash} (${siblingPath})`
    );
    process.exit(1);
  }
  console.log(`Contract OK: 55 paths / 63 operations, SHA-256 ${localHash.slice(0, 12)} matches ${siblingPath}`);
} else {
  console.log(`Contract OK: 55 paths / 63 operations, SHA-256 ${localHash.slice(0, 12)} (no sibling zen-agent contract found)`);
}
