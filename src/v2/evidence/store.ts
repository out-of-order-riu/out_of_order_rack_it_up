/**
 * Append-only filesystem evidence store (protocol §10).
 *
 *   <root>/jobs/<jobId>/attempts/<attemptId>/attempt.json   the attempt record
 *   <root>/jobs/<jobId>/attempts/<attemptId>/manifest.json  immutable manifest with the record's sha256
 *   <root>/jobs/<jobId>/verdicts/<caseId>.json              one verdict per case
 *   <root>/jobs/<jobId>/cases/<caseId>.json                 the case definition the job ran (snapshot)
 *
 * Nothing is ever overwritten: directories and files are created exclusively and then made read-only.
 * Every read re-validates the schema and the content hash, so edited evidence is refused, not trusted.
 */
import { createHash } from 'node:crypto';
import { chmod, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { AttemptSchema, CaseSchema, OpaqueId, Sha256, Slug, Text, VerdictSchema, type Attempt, type Case, type Verdict } from '../domain/schemas.js';

export const AttemptManifestSchema = z.strictObject({
  schemaVersion: z.literal(1),
  attemptId: OpaqueId,
  jobId: OpaqueId,
  caseId: Slug,
  planDigest: Sha256,
  /** Execution order within the job; unique per job. */
  sequence: z.number().int().min(0),
  source: z.strictObject({
    /** Commit of the app under test, when known. */
    revision: z.string().regex(/^[0-9a-f]{7,64}$/).nullable(),
    /** sha256 of uncommitted changes, or null for a clean tree or unknown. */
    dirtyDigest: Sha256.nullable(),
  }),
  versions: z.strictObject({ outoforder: Text(50), node: Text(50), runner: Text(50), browser: Text(100), adapter: Text(50) }),
  seed: Text(200).nullable(),
  timings: z.strictObject({ startedAt: z.iso.datetime(), durationMs: z.number().min(0) }),
  files: z.strictObject({ 'attempt.json': Sha256 }),
});
export type AttemptManifest = z.infer<typeof AttemptManifestSchema>;
export type AttemptMeta = Pick<AttemptManifest, 'sequence' | 'source' | 'versions' | 'seed'>;

export class EvidenceError extends Error {
  override name = 'EvidenceError';
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function writeOnce(file: string, text: string) {
  await writeFile(file, text, { flag: 'wx', encoding: 'utf8' });
  await chmod(file, 0o444);
}

export function openEvidenceStore(root: string) {
  if (!path.isAbsolute(root)) throw new EvidenceError('evidence root must be an absolute path');
  // IDs are checked against their schemas before they ever become path segments.
  const jobDir = (jobId: string) => path.join(root, 'jobs', OpaqueId.parse(jobId));
  const attemptDir = (jobId: string, attemptId: string) => path.join(jobDir(jobId), 'attempts', OpaqueId.parse(attemptId));

  async function readRecord(file: string, limit: number) {
    const canonicalRoot = await realpath(root);
    const canonicalFile = await realpath(file);
    if (path.relative(path.join(canonicalRoot, path.relative(root, file)), canonicalFile) !== '') {
      throw new EvidenceError('evidence location does not match its index');
    }
    const flags = process.platform === 'win32' ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const handle = await open(canonicalFile, flags);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > limit) throw new EvidenceError('invalid evidence file size or type');
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== stat.size) throw new EvidenceError('evidence changed during read');
      return buffer.toString('utf8', 0, length);
    } finally { await handle.close(); }
  }

  async function readAttempt(jobId: string, attemptId: string): Promise<{ attempt: Attempt; manifest: AttemptManifest }> {
    const dir = attemptDir(jobId, attemptId);
    const manifest = AttemptManifestSchema.parse(JSON.parse(await readRecord(path.join(dir, 'manifest.json'), 16 * 1024)));
    // Leave room for 20,000 events with maximum-length UTF-8 paths and JSON formatting.
    const text = await readRecord(path.join(dir, 'attempt.json'), 48 * 1024 * 1024);
    if (sha256(text) !== manifest.files['attempt.json']) throw new EvidenceError(`attempt ${attemptId}: record does not match its manifest hash`);
    const attempt = AttemptSchema.parse(JSON.parse(text));
    if (attempt.attemptId !== manifest.attemptId || attempt.jobId !== manifest.jobId || manifest.attemptId !== attemptId || manifest.jobId !== jobId ||
        attempt.caseId !== manifest.caseId || attempt.planDigest !== manifest.planDigest) {
      throw new EvidenceError(`attempt ${attemptId}: record, manifest and location disagree`);
    }
    return { attempt, manifest };
  }

  return {
    root,

    /** Store one attempt. Fails if the attempt already exists: evidence is append-only. */
    async writeAttempt(input: Attempt, meta: AttemptMeta): Promise<string> {
      const attempt = AttemptSchema.parse(input);
      const dir = attemptDir(attempt.jobId, attempt.attemptId);
      await mkdir(path.dirname(dir), { recursive: true });
      await mkdir(dir); // not recursive: EEXIST if this attempt was already written
      const text = JSON.stringify(attempt, null, 2);
      await writeOnce(path.join(dir, 'attempt.json'), text);
      const manifest = AttemptManifestSchema.parse({
        schemaVersion: 1, attemptId: attempt.attemptId, jobId: attempt.jobId, caseId: attempt.caseId, planDigest: attempt.planDigest,
        ...meta, timings: { startedAt: attempt.startedAt, durationMs: attempt.durationMs }, files: { 'attempt.json': sha256(text) },
      });
      // Written last: an attempt directory without a manifest is an incomplete write, reported as such.
      await writeOnce(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      return dir;
    },

    readAttempt,

    /** All complete attempts of a job in execution order, plus directories whose write never finished. */
    async listAttempts(jobId: string): Promise<{ attempts: Attempt[]; manifests: AttemptManifest[]; incomplete: string[] }> {
      let ids: string[];
      try {
        ids = await readdir(path.join(jobDir(jobId), 'attempts'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { attempts: [], manifests: [], incomplete: [] };
        throw error;
      }
      const complete: { attempt: Attempt; manifest: AttemptManifest }[] = [];
      const incomplete: string[] = [];
      for (const id of ids.sort()) {
        if (!OpaqueId.safeParse(id).success) throw new EvidenceError(`unexpected entry in the evidence store: ${JSON.stringify(id)}`);
        try {
          complete.push(await readAttempt(jobId, id));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          incomplete.push(id);
        }
      }
      complete.sort((a, b) => a.manifest.sequence - b.manifest.sequence);
      if (new Set(complete.map(c => c.manifest.sequence)).size !== complete.length) throw new EvidenceError(`job ${jobId}: two attempts share a sequence number`);
      return { attempts: complete.map(c => c.attempt), manifests: complete.map(c => c.manifest), incomplete };
    },

    /** Store a case verdict. Fails if the case already has one in this job. */
    async writeVerdict(input: Verdict): Promise<string> {
      const verdict = VerdictSchema.parse(input);
      const dir = path.join(jobDir(verdict.jobId), 'verdicts');
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${Slug.parse(verdict.caseId)}.json`);
      await writeOnce(file, JSON.stringify(verdict, null, 2));
      return file;
    },

    /** Snapshot the case a job runs, before its first attempt, so later comparisons see what was actually tested. */
    async writeCase(jobId: string, input: Case): Promise<string> {
      const c = CaseSchema.parse(input);
      const dir = path.join(jobDir(jobId), 'cases');
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${c.id}.json`);
      await writeOnce(file, JSON.stringify(c, null, 2));
      return file;
    },

    /** The case snapshots of a job, sorted by case ID. */
    async listCases(jobId: string): Promise<Case[]> {
      let names: string[];
      try {
        names = await readdir(path.join(jobDir(jobId), 'cases'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const out: Case[] = [];
      if (names.length > 100) throw new EvidenceError('too many case snapshots');
      for (const name of names.sort()) {
        const id = name.replace(/\.json$/, '');
        if (!Slug.safeParse(id).success || !name.endsWith('.json')) throw new EvidenceError(`unexpected entry in the evidence store: ${JSON.stringify(name)}`);
        const c = CaseSchema.parse(JSON.parse(await readRecord(path.join(jobDir(jobId), 'cases', name), 1024 * 1024)));
        if (c.id !== id) throw new EvidenceError(`case snapshot ${name} holds case ${c.id}`);
        out.push(c);
      }
      return out;
    },

    async readVerdict(jobId: string, caseId: string): Promise<Verdict> {
      const file = path.join(jobDir(jobId), 'verdicts', `${Slug.parse(caseId)}.json`);
      const verdict = VerdictSchema.parse(JSON.parse(await readRecord(file, 64 * 1024)));
      if (verdict.jobId !== jobId || verdict.caseId !== caseId) throw new EvidenceError('verdict location does not match its record');
      return verdict;
    },
  };
}
export type EvidenceStore = ReturnType<typeof openEvidenceStore>;
