import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { EventSchema, OpaqueId, ROLE_SCHEDULE, SCHEDULES, type AdapterEvent } from '../../src/v2/domain/schemas.js';
import { ATTEMPT_ROLES } from '../../src/v2/domain/failureCodes.js';

const require = createRequire(import.meta.url);
/** This adapter's package.json: next to the source in development, one level up from dist/ when packaged. */
function ownVersion(): string {
  for (const file of ['./package.json', '../package.json']) {
    try {
      const pkg = require(file) as { name?: string; version?: string };
      if (pkg.name === '@outoforder/playwright' && pkg.version) return pkg.version;
    } catch { /* try the next location */ }
  }
  return 'unknown';
}
const defaults = { native: 'native', forward: 'control', reverse: 'treatment', sham: 'sham' } as const;
type Payload<T> = T extends AdapterEvent ? Omit<T, 'schemaVersion' | 'attemptId' | 'seq' | 't'> : never;

export function startLog(browserVersion: string) {
  if (!Object.keys(process.env).some(k => k.startsWith('OUTOFORDER_'))) return;
  const schedule = z.enum(SCHEDULES).parse(process.env.OUTOFORDER_SCHEDULE);
  const role = z.enum(ATTEMPT_ROLES).parse(process.env.OUTOFORDER_ROLE ?? defaults[schedule]);
  if (ROLE_SCHEDULE[role] !== schedule) throw Error('Attempt role and schedule disagree');
  const attemptId = OpaqueId.parse(process.env.OUTOFORDER_ATTEMPT_ID);
  const file = z.string().min(1).parse(process.env.OUTOFORDER_EVENT_FILE);
  writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  const start = performance.now();
  let seq = 0;
  let closed = false;
  function emit(payload: Payload<AdapterEvent>) {
    if (closed) return;
    const line = EventSchema.parse({ ...payload, schemaVersion: 1, attemptId, seq, t: performance.now() - start });
    appendFileSync(file, JSON.stringify(line) + '\n');
    seq++;
    closed = payload.type === 'attempt-end';
  }
  emit({ type: 'attempt-start', schedule, role, browserVersion,
    runnerVersion: require('@playwright/test/package.json').version,
    adapterVersion: ownVersion() });
  return { schedule, emit };
}
