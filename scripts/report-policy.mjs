// Source checkout only. Consume one trusted, recorded V2 projection, never a job manifest.
import { z } from 'zod';
import { open, lstat } from 'node:fs/promises';
import { resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ATTEMPT_ROLES, FAILURE_CODES, FUNNEL_STAGES } from '../src/v2/domain/failureCodes.ts';

const count = z.int().nonnegative();
const role = z.strictObject({ run: count, valid: count, violated: count })
  .refine(x => x.run >= x.valid && x.valid >= x.violated);
const row = z.strictObject({
  caseId: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
  disposition: z.enum(['confirmed','no-violation-observed','timing-sensitive','suspected','intermittent','inconclusive','inapplicable']),
  stoppedAt: z.enum(FUNNEL_STAGES).nullable(),
  code: z.enum(Object.keys(FAILURE_CODES)).nullable(),
  counts: z.strictObject(Object.fromEntries(ATTEMPT_ROLES.map(k => [k, role]))),
}).refine(r => {
  if (r.code) return FAILURE_CODES[r.code].disposition === r.disposition &&
    r.stoppedAt !== null && (r.disposition !== 'inapplicable' || r.stoppedAt === 'control-valid');
  if (['inconclusive','inapplicable'].includes(r.disposition)) return false;
  return r.stoppedAt === (r.disposition === 'confirmed' ? null : 'confirmed');
});
const schema = z.strictObject({
  state: z.literal('recorded'),
  funnel: z.strictObject({
    stages: z.strictObject(Object.fromEntries(FUNNEL_STAGES.map(k => [k, count]))),
    stops: z.record(z.string(), count),
  }),
  cases: z.array(row).max(500),
});

export function policy(input, threshold = 1) {
  const parsed = schema.safeParse(input);
  if (!parsed.success || !Number.isSafeInteger(threshold) || threshold < 1) return 3;
  const { cases, funnel } = parsed.data;
  if (new Set(cases.map(x => x.caseId)).size !== cases.length) return 3;
  for (const [i, k] of FUNNEL_STAGES.entries()) {
    const total = cases.filter(r => !i || !r.stoppedAt || FUNNEL_STAGES.indexOf(r.stoppedAt) > i).length;
    if (total !== funnel.stages[k]) return 3;
  }
  const codes = cases.map(r => r.code).filter(Boolean);
  if (Object.keys(funnel.stops).length !== new Set(codes).size ||
      codes.some(code => funnel.stops[code] !== codes.filter(c => c === code).length)) return 3;
  if (!cases.length || cases.some(r => {
    const c = r.counts;
    if (!['confirmed','no-violation-observed'].includes(r.disposition)) return true;
    if (!c.native.valid || c.control.valid < 3 || !c.treatment.valid ||
        Object.values(c).some(v => v.valid !== v.run)) return true;
    if (r.disposition === 'no-violation-observed') return Object.values(c).some(v => v.violated);
    return c.native.violated || c.control.violated || !c.treatment.violated ||
      !c.sham.valid || c.sham.violated || c['confirm-control'].valid < 3 ||
      c['confirm-control'].violated || c['confirm-treatment'].violated < 3 ||
      c['confirm-treatment'].violated !== c['confirm-treatment'].run;
  })) return 2;
  return funnel.stages.confirmed >= threshold ? 1 : 0;
}

export async function check(args) {
  const [file, threshold = '1'] = args;
  if (args.length > 2 || !file?.endsWith('.json') || !/^[1-9]\d*$/.test(threshold) ||
      isAbsolute(file) || /[:\\]/.test(file) || file.split('/').includes('..')) return 3;
  const name = relative(process.cwd(), resolve(file));
  let handle;
  try {
    let part = process.cwd();
    for (const segment of name.split(/[/\\]/)) {
      part = resolve(part, segment);
      if ((await lstat(part)).isSymbolicLink()) return 3;
    }
    if (!(await lstat(part)).isFile()) return 3;
    handle = await open(part, 'r');
    const max = 1024 * 1024;
    const buffer = Buffer.alloc(max + 1);
    let used = 0;
    while (used <= max) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    if (used > max) return 3;
    return policy(JSON.parse(buffer.toString('utf8', 0, used)), Number(threshold));
  } catch (err) {
    return err instanceof SyntaxError || ['ENOENT','ENOTDIR'].includes(err.code) ? 3 : 4;
  } finally {
    await handle?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await check(process.argv.slice(2)).catch(() => 4);
  console.log(['Evaluated below confirmation threshold', 'Confirmation threshold reached',
    'Incomplete coverage or unresolved signal. Review all cases including confirmations.',
    'Missing or invalid recorded projection, path or threshold', 'Report infrastructure error'][code]);
  process.exitCode = code;
}
