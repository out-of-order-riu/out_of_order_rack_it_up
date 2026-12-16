import { constants, closeSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, sha256Hex } from './domain/approval.js';
import { Sha256, Slug } from './domain/schemas.js';

export const CONFIG_NAMES = ['playwright.config.ts', 'playwright.config.mts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs'];

export function projectScope(canonicalRoot: string, project: string): string {
  return sha256Hex(canonicalJson([canonicalRoot, Slug.parse(project)]));
}

export function within(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

export function realFile(root: string, file: string): string {
  if (!within(root, file) || realpathSync.native(root) !== root) throw new Error('file outside bound root');
  const real = realpathSync.native(file);
  if (!within(root, real) || !statSync(real).isFile()) throw new Error('file outside bound root or not regular');
  return real;
}

/** Read at most limit + 1 bytes, checking the opened file before consuming any contents. */
export function readProjectFile(root: string, file: string, limit: number): string {
  const real = realFile(root, file);
  const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const fd = openSync(real, flags);
  try {
    const opened = fstatSync(fd, { bigint: true });
    const current = statSync(realFile(root, file), { bigint: true });
    if (!opened.isFile() || opened.dev !== current.dev || opened.ino !== current.ino || opened.size > limit) {
      throw new Error('file changed or exceeds inspection budget');
    }
    const size = Number(opened.size);
    const bytes = Buffer.allocUnsafe(size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== size) throw new Error('file changed during inspection');
    return bytes.toString('utf8', 0, length);
  } finally { closeSync(fd); }
}

export const grantFile = (home: string, project: string, scope: string, caseId: string) =>
  path.join(home, 'grants', Slug.parse(project), Sha256.parse(scope), `${Slug.parse(caseId)}.json`);

export function readProjectGrant(home: string, project: string, scope: string, caseId: string): unknown {
  try {
    const root = realpathSync.native(home);
    return JSON.parse(readProjectFile(root, grantFile(root, project, scope, caseId), 4096)) as unknown;
  } catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined; }
}
