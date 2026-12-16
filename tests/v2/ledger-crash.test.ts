import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../../src/v2/ledger/ledger.js';
import { DIGEST } from './fixtures.js';

const child = fileURLToPath(new URL('./crash-child.ts', import.meta.url));
let dir: string;

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'ooo-crash-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** Start the child, wait until it is inside an open write transaction, then hard-kill it. */
function crashMidWrite(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', child, file, DIGEST], { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    let killed = false;
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.stdout.on('data', (d: Buffer) => { if (d.toString().includes('in-transaction')) killed = p.kill('SIGKILL'); });
    p.on('exit', code => {
      if (killed) resolve();
      else reject(new Error(`child exited (${String(code)}) before reaching the transaction: ${err}`));
    });
  });
}

it('survives a hard kill mid-write: committed rows stay, the torn write is gone, recovery quarantines', async () => {
  const file = path.join(dir, 'ledger.sqlite');
  await crashMidWrite(file);

  const check = new DatabaseSync(file);
  expect(check.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
  check.close();

  // Restart after the dead holder's 60 s lease expired.
  const ledger = openLedger(file, { now: () => Date.now() + 61_000 });
  try {
    expect(ledger.getJob('job-uncommitted')).toBeUndefined();
    expect(ledger.getJob('job-committed')?.state).toBe('control');
    expect(ledger.attempts('job-committed')).toHaveLength(1);
    expect(ledger.leaseState('mealie-db')).toBe('held');

    const recovered = ledger.recoverInterrupted();
    expect(recovered.map(j => [j.id, j.state])).toEqual([['job-committed', 'interrupted']]);
    expect(ledger.leaseState('mealie-db')).toBe('quarantined');
    expect(ledger.jobEnd('job-committed')).toBe('interrupted');
    expect(ledger.recoverInterrupted()).toEqual([]);
  } finally {
    ledger.close();
  }
}, 30_000);

it('refuses a ledger written by a newer build instead of touching it', () => {
  const file = path.join(dir, 'newer.sqlite');
  const db = new DatabaseSync(file);
  db.exec('PRAGMA user_version = 99');
  db.close();
  expect(() => openLedger(file)).toThrow(/newer than this build/);
  const after = new DatabaseSync(file);
  expect(after.prepare('PRAGMA user_version').get()).toEqual({ user_version: 99 });
  expect(after.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all()).toEqual([]);
  expect(after.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'delete' });
  after.close();
});
