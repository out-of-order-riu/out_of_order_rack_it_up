import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { EventSchema, OpaqueId, ROLE_SCHEDULE, type AdapterEvent } from '../../src/v2/domain/schemas.js';

const require = createRequire(import.meta.url);
const defaults = { native: 'native', forward: 'control', reverse: 'treatment' } as const;
type Payload<T> = T extends AdapterEvent ? Omit<T, 'schemaVersion' | 'attemptId' | 'seq' | 't'> : never;

export function startLog(browserVersion: string) {
  if (!Object.keys(process.env).some(k => k.startsWith('OUTOFORDER_'))) return;
  const schedule = z.enum(['native', 'forward', 'reverse']).parse(process.env.OUTOFORDER_SCHEDULE);
  const role = z.enum(['native', 'control', 'treatment', 'confirm-control', 'confirm-treatment'])
    .parse(process.env.OUTOFORDER_ROLE ?? defaults[schedule]);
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
    adapterVersion: require('./package.json').version });
  return { schedule, emit };
}
