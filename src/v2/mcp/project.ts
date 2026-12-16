import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { checkGrant, isLoopbackOrigin, planDigest, sha256Hex, type GrantCheck } from '../domain/approval.js';
import { supportCode } from '../domain/adjudicate.js';
import { ManifestSchema, SCHEDULES, Slug, type Case, type Manifest } from '../domain/schemas.js';
import type { FailureCode } from '../domain/failureCodes.js';
import { CONFIG_NAMES, projectScope, readProjectFile, readProjectGrant, realFile } from '../project.js';

const MAX_SOURCE_BYTES = 1024 * 1024;
const MAX_INSPECTION_BYTES = 8 * MAX_SOURCE_BYTES;
const MAX_METADATA_BYTES = 64 * 1024;
type Versions = { adapter: string; adapterRunnerRange: string };
type GrantStatus = 'valid' | 'missing' | 'unchecked' | Extract<GrantCheck, { ok: false }>['reason'];
type Contract = 'test-file' | 'runner-config' | 'playwright-test';
type Inputs =
  | { ok: true; testFileSha256: string; configSha256: string }
  | { ok: false; code: 'TEST_NOT_FOUND' | 'UNSUPPORTED_RUNNER'; missing: Contract };

const RunnerMetadata = z.object({
  name: z.literal('@playwright/test'),
  version: z.string(),
  exports: z.object({ './package.json': z.literal('./package.json') }).nullish(),
});

function present(file: string): boolean {
  try { lstatSync(file); return true; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

/** Follow the coordinator's config search, bounded to the project. */
function runnerConfig(root: string, testFile: string): { config: string | undefined; cwd: string } {
  let packageDir: string | undefined;
  for (let dir = path.dirname(testFile); ; dir = path.dirname(dir)) {
    const config = CONFIG_NAMES.map(name => path.join(dir, name)).find(present);
    if (config) return { config, cwd: dir };
    if (!packageDir && present(path.join(dir, 'package.json'))) packageDir = dir;
    if (dir === root) return { config: undefined, cwd: packageDir ?? root };
  }
}

function runnerCompatible(root: string, cwd: string, version: string): boolean {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    const pkg = path.join(dir, 'node_modules', '@playwright', 'test');
    if (present(pkg)) {
      const value = RunnerMetadata.safeParse(JSON.parse(readProjectFile(root, path.join(pkg, 'package.json'), MAX_METADATA_BYTES)));
      if (!value.success || value.data.version !== version) return false;
      realFile(root, path.join(pkg, 'cli.js'));
      return true;
    }
    if (dir === root) return false;
  }
}

function inspectInputs(root: string, c: Case, version: string, digest: (file: string) => string): Inputs {
  const test = path.resolve(root, c.test.file);
  let testFileSha256: string;
  try { testFileSha256 = digest(test); }
  catch { return { ok: false, code: 'TEST_NOT_FOUND', missing: 'test-file' }; }
  let cwd: string;
  let configSha256: string;
  try {
    const runner = runnerConfig(root, test);
    cwd = runner.cwd;
    configSha256 = runner.config ? digest(runner.config) : sha256Hex('');
  } catch { return { ok: false, code: 'UNSUPPORTED_RUNNER', missing: 'runner-config' }; }
  try {
    if (runnerCompatible(root, cwd, version)) return { ok: true, testFileSha256, configSha256 };
  } catch { /* Treat invalid or inaccessible package metadata as unsupported. */ }
  return { ok: false, code: 'UNSUPPORTED_RUNNER', missing: 'playwright-test' };
}

function inspect(root: string, manifest: Manifest, scope: string, home: string, versions: Versions) {
  const target = isLoopbackOrigin(manifest.target.origin) ? 'loopback' : 'unauthorized';
  const hashes = new Map<string, string>();
  let remaining = MAX_INSPECTION_BYTES;
  const digest = (file: string) => {
    const cached = hashes.get(file);
    if (cached !== undefined) return cached;
    const source = readProjectFile(root, file, Math.min(MAX_SOURCE_BYTES, remaining));
    remaining = Math.max(0, remaining - Buffer.byteLength(source));
    const hash = sha256Hex(source);
    hashes.set(file, hash);
    return hash;
  };
  const now = new Date();
  return manifest.cases.map(c => {
    const support = supportCode(c);
    const inputs = inspectInputs(root, c, versions.adapterRunnerRange, digest);
    const code: FailureCode | null = support ?? (target === 'unauthorized' ? 'TARGET_NOT_AUTHORIZED' : inputs.ok ? null : inputs.code);
    const hash = inputs.ok && code === null ? planDigest({ case: c, adapterVersion: versions.adapter, ...inputs }) : null;
    let grant: GrantStatus = 'unchecked';
    if (hash !== null) {
      const raw = readProjectGrant(home, manifest.project, scope, c.id);
      const checked = checkGrant(raw, { project: manifest.project, projectScope: scope, caseId: c.id, planDigest: hash, origin: manifest.target.origin, now });
      grant = raw === null ? 'missing' : checked.ok ? 'valid' : checked.reason;
    }
    return {
      caseId: c.id, supportCode: support, code,
      runner: inputs.ok ? 'compatible' : inputs.missing === 'playwright-test' ? 'unsupported' : 'unchecked',
      missingContracts: inputs.ok ? [] : [inputs.missing], planDigest: hash, grant,
    };
  });
}

export type InspectProject = ReturnType<typeof bindProject>['inspectProject'];

/** The operator's manifest is snapshotted for the lifetime of the read surface. */
export function bindProject(file: string, home: string, versions: Versions) {
  const absolute = path.resolve(file);
  const root = realpathSync.native(path.dirname(absolute));
  const manifest = JSON.parse(readProjectFile(root, path.join(root, path.basename(absolute)), MAX_SOURCE_BYTES)) as unknown;
  const project = Slug.parse((manifest as { project?: unknown } | null)?.project);
  const scope = projectScope(root, project);
  return {
    project, projectScope: scope, manifest,
    inspectProject(validated: Manifest) { return inspect(root, validated, scope, home, versions); },
  };
}

export function projectDoctor(project: string, manifest: unknown, inspectProject: InspectProject) {
  const parsed = ManifestSchema.safeParse(manifest);
  const matching = parsed.success && parsed.data.project === project;
  const cases = matching ? inspectProject(parsed.data) : [];
  const runtime = Number(process.versions.node.split('.')[0]) >= 24 ? 'compatible' : 'unsupported';
  return {
    schemaVersion: 1, project, manifestValid: matching,
    staticValid: matching && runtime === 'compatible' && cases.every(c => c.code === null),
    code: matching ? null : 'MANIFEST_INVALID',
    runtime, supportedSchedules: SCHEDULES,
    chromium: 'unchecked', testSelection: 'unchecked', fixtureReadiness: 'unchecked',
    cases,
  };
}
