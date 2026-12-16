/**
 * Run one command as an argument array: never through a shell. A deadline or an abort kills the whole
 * process tree, because Playwright and fixture scripts start children of their own.
 */
import { spawn, spawnSync } from 'node:child_process';

export interface ProcessResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  cancelled: boolean;
  /** Last 64 KiB of stdout. */
  stdout: string;
  /** Last 8 KiB of stderr, for the operator's diagnostics only; never stored as evidence. */
  stderr: string;
  /** The command could not start at all (for example, not found). */
  spawnError: string | null;
}

const tail = (text: string, max: number) => (text.length > max ? text.slice(-max) : text);

function killTree(pid: number) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  else {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

export function runProcess(argv: readonly string[], options: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number; signal?: AbortSignal }): Promise<ProcessResult> {
  // `node` means this Node, so fixture scripts work without node on PATH (nvm, packaged installs).
  const [command, ...args] = argv[0] === 'node' ? [process.execPath, ...argv.slice(1)] : argv;
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let cancelled = false;
    if (options.signal?.aborted) {
      resolve({ exitCode: null, signal: null, timedOut: false, cancelled: true, stdout, stderr, spawnError: null });
      return;
    }
    const child = spawn(command as string, args, {
      cwd: options.cwd, env: options.env ?? process.env, shell: false, windowsHide: true,
      detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stopAll = () => { if (child.pid !== undefined) killTree(child.pid); };
    const timer = setTimeout(() => { timedOut = true; stopAll(); }, options.timeoutMs);
    const onAbort = () => { cancelled = true; stopAll(); };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d: Buffer) => { stdout = tail(stdout + d.toString(), 65_536); });
    child.stderr.on('data', (d: Buffer) => { stderr = tail(stderr + d.toString(), 8_192); });
    const done = (result: Omit<ProcessResult, 'stdout' | 'stderr' | 'timedOut' | 'cancelled'>) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      resolve({ ...result, timedOut, cancelled, stdout, stderr });
    };
    child.on('error', error => { done({ exitCode: null, signal: null, spawnError: error.message }); });
    child.on('close', (code, signal) => { done({ exitCode: code, signal, spawnError: null }); });
  });
}
