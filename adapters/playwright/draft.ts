import { z } from 'zod';

const id = z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/);
const operation = z.object({
  method: z.literal('GET'),
  path: z.string().regex(/^\/[^?#]*$/),
  query: z.record(z.string(), z.string()),
}).strict();

export const operations = z.record(id, operation).refine(
  value => Object.keys(value).length === 2, 'Stage 0 requires two operations',
);

const attempt = z.object({
  attemptId: id,
  schedule: z.enum(['forward', 'reverse']),
  file: z.string().min(1),
});

export function settings() {
  if (!Object.keys(process.env).some(k => k.startsWith('OUTOFORDER_'))) return;
  return attempt.parse({
    attemptId: process.env.OUTOFORDER_ATTEMPT_ID,
    schedule: process.env.OUTOFORDER_SCHEDULE,
    file: process.env.OUTOFORDER_EVENT_FILE,
  });
}

export const event = attempt.omit({ file: true }).extend({
  schemaVersion: z.literal(1),
  seq: z.number().int().positive(),
  elapsedMs: z.number().nonnegative(),
  type: z.enum(['seen', 'held', 'released', 'delivered', 'failed', 'step-start', 'step-end']),
  id,
  outcome: z.enum(['passed', 'failed']).optional(),
});
