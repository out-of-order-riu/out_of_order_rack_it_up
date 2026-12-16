import { describe, expect, it } from 'vitest';
import { runProcess } from '../../src/v2/coordinator/process.js';

// A parent that starts a long-lived child and then waits forever: the deadline must take both down.
const parentWithChild = "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});setInterval(()=>{},1000)";

describe('runProcess', () => {
  it('runs an argument array without a shell and captures output', async () => {
    const r = await runProcess(['node', '-e', 'console.log("a && b | c")'], { cwd: process.cwd(), timeoutMs: 20_000 });
    expect(r).toMatchObject({ exitCode: 0, timedOut: false, cancelled: false, spawnError: null });
    expect(r.stdout.trim()).toBe('a && b | c');
  });

  it('kills the whole tree at the deadline', async () => {
    const t0 = Date.now();
    const r = await runProcess(['node', '-e', parentWithChild], { cwd: process.cwd(), timeoutMs: 800 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - t0).toBeLessThan(10_000);
  }, 20_000);

  it('stops on abort and says so', async () => {
    const abort = new AbortController();
    setTimeout(() => { abort.abort(); }, 300);
    const r = await runProcess(['node', '-e', parentWithChild], { cwd: process.cwd(), timeoutMs: 60_000, signal: abort.signal });
    expect(r.cancelled).toBe(true);
  }, 20_000);

  it('reports a command that cannot start', async () => {
    const r = await runProcess(['definitely-not-a-command-ooo'], { cwd: process.cwd(), timeoutMs: 5_000 });
    expect(r.exitCode).toBeNull();
    expect(r.spawnError).not.toBeNull();
  });
});
