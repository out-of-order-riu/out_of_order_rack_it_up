/**
 * `outoforder test …`: the V2 commands, registered next to the V1 commands without changing them.
 * Approval is interactive on purpose: an agent driving a non-interactive shell cannot grant itself access.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { supportCode } from '../domain/adjudicate.js';
import { checkGrant, GrantSchema, isLoopbackOrigin, type Grant } from '../domain/approval.js';
import { FAILURE_CODES, type FailureCode } from '../domain/failureCodes.js';
import { ManifestSchema, OpaqueId, Slug, TERMINAL_JOB_STATES, type Case, type Manifest } from '../domain/schemas.js';
import { describePlan, recoverJobs, runCase, type CoordinatorDeps } from '../coordinator/coordinator.js';
import { checkSelection, cleanEnv } from '../coordinator/playwright.js';
import { runProcess } from '../coordinator/process.js';
import { openEvidenceStore } from '../evidence/store.js';
import { openLedger } from '../ledger/ledger.js';
import { serveStdio } from '../mcp/server.js';

const readJson = (url: URL) => JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;

export function versions() {
  const root = readJson(new URL('../../../package.json', import.meta.url)) as { version: string };
  const adapter = readJson(new URL('../../../adapters/playwright/package.json', import.meta.url)) as { version: string; peerDependencies: Record<string, string> };
  return { outoforder: root.version, adapter: adapter.version, adapterRunnerRange: adapter.peerDependencies['@playwright/test'] ?? 'unknown' };
}

/** Where V2 keeps its ledger, evidence and grants: outside any repository. */
export function dataDir() {
  return path.resolve(process.env.OUTOFORDER_HOME ?? path.join(homedir(), '.outoforder', 'v2'));
}

function loadManifest(file: string): { root: string; manifest: Manifest } {
  const abs = path.resolve(file);
  const parsed = ManifestSchema.safeParse(JSON.parse(readFileSync(abs, 'utf8')));
  if (!parsed.success) {
    const issues = parsed.error.issues.slice(0, 20).map(i => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`MANIFEST_INVALID: ${abs}\n${issues}`);
  }
  return { root: path.dirname(abs), manifest: parsed.data };
}

function open() {
  const home = dataDir();
  mkdirSync(home, { recursive: true });
  return { home, ledger: openLedger(path.join(home, 'ledger.sqlite')), store: openEvidenceStore(path.join(home, 'evidence')) };
}

const grantFile = (home: string, project: string, caseId: string) => path.join(home, 'grants', Slug.parse(project), `${Slug.parse(caseId)}.json`);
function readGrant(home: string, project: string, caseId: string): unknown {
  const file = grantFile(home, project, caseId);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

function pickCases(manifest: Manifest, caseId: string | undefined): Case[] {
  if (!caseId) return manifest.cases;
  const c = manifest.cases.find(x => x.id === caseId);
  if (!c) throw new Error(`no case ${caseId} in the manifest`);
  return [c];
}

const remedy = (code: string | null | undefined) => (code && Object.hasOwn(FAILURE_CODES, code) ? FAILURE_CODES[code as FailureCode].remedy : '');

export function registerTestCommands(program: Command) {
  const test = program.command('test').description('V2: run a developer-authored Playwright test as a controlled reordering experiment');
  const withManifest = (cmd: Command) => cmd.option('--manifest <file>', 'the V2 manifest', 'outoforder.v2.json');
  const fail = (error: unknown) => program.error(error instanceof Error ? error.message : String(error));

  withManifest(test.command('validate').description('check the manifest; runs nothing')).action((o: { manifest: string }) => {
    try {
      const { manifest } = loadManifest(o.manifest);
      for (const c of manifest.cases) {
        const code = supportCode(c);
        console.log(`${code ? '✗' : '✓'} ${c.id}${code ? ` ${code}: ${remedy(code)}` : ''}`);
      }
      if (!isLoopbackOrigin(manifest.target.origin)) console.log(`✗ target ${manifest.target.origin}: TARGET_NOT_AUTHORIZED: ${remedy('TARGET_NOT_AUTHORIZED')}`);
    } catch (error) { fail(error); }
  });

  withManifest(test.command('doctor').description('check Node, the data directory, the runner, Chromium and test selection')).action(async (o: { manifest: string }) => {
    let bad = 0;
    const check = (good: boolean, label: string, detail = '') => { if (!good) bad++; console.log(`${good ? '✓' : '✗'} ${label}${detail ? ` ${detail}` : ''}`); };
    const major = Number(process.versions.node.split('.')[0]);
    check(major >= 24, `Node ${process.version}`, major >= 24 ? '' : '(V2 needs Node 24 or newer for node:sqlite)');
    try {
      const { home, ledger } = open();
      ledger.close();
      check(true, `data directory ${home}`);
      const { root, manifest } = loadManifest(o.manifest);
      check(true, `manifest ${manifest.project} (${manifest.cases.length} cases)`);
      check(isLoopbackOrigin(manifest.target.origin), `target ${manifest.target.origin}`, isLoopbackOrigin(manifest.target.origin) ? '' : 'TARGET_NOT_AUTHORIZED');
      const v = versions();
      const scratch = path.join(home, 'work', `doctor-${randomUUID()}`);
      mkdirSync(scratch, { recursive: true });
      for (const c of manifest.cases) {
        const plan = describePlan(root, manifest, c, v.adapter);
        const code = supportCode(c);
        check(!code, `${c.id}: envelope`, code ?? '');
        if (!plan.located.ok) { check(false, `${c.id}: runner`, `${plan.located.code} ${plan.located.observation}`); continue; }
        const r = plan.located.runner;
        check(r.version === v.adapterRunnerRange, `${c.id}: @playwright/test ${r.version}`, r.version === v.adapterRunnerRange ? '' : `UNSUPPORTED_RUNNER (adapter supports ${v.adapterRunnerRange})`);
        const chromium = await runProcess([process.execPath, '-e', "const {chromium}=require('@playwright/test');process.stdout.write(require('fs').existsSync(chromium.executablePath())?'ok':'missing')"], { cwd: r.cwd, env: cleanEnv(), timeoutMs: 30_000 });
        check(chromium.stdout === 'ok', `${c.id}: Chromium`, chromium.stdout === 'ok' ? '' : 'UNSUPPORTED_RUNNER (run `npx playwright install chromium`)');
        const sel = await checkSelection(r, c, path.join(scratch, `${c.id}.json`), c.timing.attemptDeadlineMs);
        check(sel.ok, `${c.id}: test selection`, sel.ok ? '' : `${sel.code} ${sel.observation}`);
        const grant = checkGrant(readGrant(home, manifest.project, c.id), { project: manifest.project, caseId: c.id, planDigest: plan.planDigest, origin: plan.origin, now: new Date() });
        console.log(`  approval: ${grant.ok ? 'valid' : grant.reason === 'invalid' ? 'none (run `outoforder test approve`)' : grant.reason}`);
      }
      rmSync(scratch, { recursive: true, force: true });
    } catch (error) { check(false, error instanceof Error ? error.message : String(error)); }
    if (bad) process.exitCode = 1;
  });

  withManifest(test.command('plan').description('show what a run would do and its plan digest; runs nothing'))
    .option('--case <id>', 'one case').action((o: { manifest: string; case?: string }) => {
      try {
        const { root, manifest } = loadManifest(o.manifest);
        const home = dataDir();
        for (const c of pickCases(manifest, o.case)) {
          const plan = describePlan(root, manifest, c, versions().adapter);
          const grant = checkGrant(readGrant(home, manifest.project, c.id), { project: manifest.project, caseId: c.id, planDigest: plan.planDigest, origin: plan.origin, now: new Date() });
          console.log(`${c.id}\n  test      ${c.test.file} › ${c.test.title}\n  target    ${plan.origin}\n  pair      ${c.pair.earlier} then ${c.pair.later}; assertions ${c.assertions.join(', ')}`);
          console.log(`  attempts  at most ${plan.maxAttempts}: native, ${c.budget.controls} controls, treatment, sham, ${c.budget.confirmations} confirmation pairs`);
          console.log(`  plan      ${plan.planDigest}\n  approval  ${grant.ok ? 'valid' : grant.reason === 'invalid' ? 'none' : grant.reason}`);
        }
      } catch (error) { fail(error); }
    });

  withManifest(test.command('approve').description('approve one case\'s exact plan against its loopback target (interactive)'))
    .requiredOption('--case <id>', 'the case to approve').option('--days <n>', 'how long the approval lasts (1-30)', '7')
    .action(async (o: { manifest: string; case: string; days: string }) => {
      try {
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('approve must be run by the developer in an interactive terminal');
        const days = Number(o.days);
        if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('--days must be an integer from 1 to 30');
        const { root, manifest } = loadManifest(o.manifest);
        const [c] = pickCases(manifest, o.case) as [Case];
        const plan = describePlan(root, manifest, c, versions().adapter);
        if (!isLoopbackOrigin(plan.origin)) throw new Error(`TARGET_NOT_AUTHORIZED: ${plan.origin} is not a loopback origin`);
        console.log(`Approve ${manifest.project}/${c.id}\n  runs     ${c.test.file} › ${c.test.title}\n  against  ${plan.origin}\n  fixture  reset: ${c.fixture.reset.join(' ')}\n           ready: ${c.fixture.ready.join(' ')}\n           cleanup: ${c.fixture.cleanup.join(' ')}\n  plan     ${plan.planDigest}\n  for      ${days} days. Any change to the case, test file, config or adapter voids it.`);
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question(`Type the case id (${c.id}) to approve: `);
        rl.close();
        if (answer.trim() !== c.id) throw new Error('not approved');
        const now = new Date();
        const grant: Grant = GrantSchema.parse({
          schemaVersion: 1, grantId: `grant-${randomUUID()}`, project: manifest.project, caseId: c.id, planDigest: plan.planDigest,
          origin: plan.origin, grantedAt: now.toISOString(), expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
        });
        const file = grantFile(dataDir(), manifest.project, c.id);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(grant, null, 2), { mode: 0o600 });
        console.log(`Approved until ${grant.expiresAt}`);
      } catch (error) { fail(error); }
    });

  withManifest(test.command('run').description('run cases through the protocol and record verdicts'))
    .option('--case <id>', 'one case (default: all)').option('--verify-fix', 'fix verification: every treatment must pass', false)
    .option('--request-key <key>', 'idempotency key; repeating it returns the earlier job')
    .action(async (o: { manifest: string; case?: string; verifyFix: boolean; requestKey?: string }) => {
      const { home, ledger, store } = open();
      const abort = new AbortController();
      const onSigint = () => { console.error('cancelling…'); abort.abort(); };
      process.on('SIGINT', onSigint);
      try {
        const { root, manifest } = loadManifest(o.manifest);
        for (const v of await recoverJobs({ ledger, store })) console.log(`recovered ${v.jobId}/${v.caseId}: ${v.disposition} ${v.code ?? ''}`);
        const deps: CoordinatorDeps = { ledger, store, workDir: path.join(home, 'work'), versions: versions(), log: line => { console.log(`  ${line}`); } };
        for (const c of pickCases(manifest, o.case)) {
          if (abort.signal.aborted) break;
          console.log(`${manifest.project}/${c.id}`);
          const requestKey = o.requestKey ? `${o.requestKey}:${c.id}` : randomUUID();
          const r = await runCase(deps, { root, manifest, caseId: c.id, requestKey, grant: readGrant(home, manifest.project, c.id), verifyFix: o.verifyFix, signal: abort.signal });
          const v = r.verdict;
          console.log(`  job ${r.job.id} ${r.job.state}${r.created ? '' : ' (existing job for this request key)'}`);
          if (v) console.log(`  ${v.disposition}${v.code ? ` ${v.code}` : ''}${v.violatedAssertion ? ` · ${v.violatedAssertion}` : ''}${v.code ? `\n  → ${remedy(v.code)}` : ''}`);
        }
      } catch (error) { fail(error); } finally {
        process.off('SIGINT', onSigint);
        ledger.close();
      }
    });

  withManifest(test.command('status').description('list recent jobs, or show one job')).argument('[jobId]')
    .action((jobId: string | undefined, o: { manifest: string }) => {
      const { ledger } = open();
      try {
        if (!jobId) {
          const { manifest } = loadManifest(o.manifest);
          for (const j of ledger.listJobs(manifest.project, { limit: 20 })) console.log(`${j.id}  ${new Date(j.createdAt).toISOString()}  ${j.state}`);
          return;
        }
        const job = ledger.getJob(OpaqueId.parse(jobId));
        if (!job) throw new Error(`no job ${jobId}`);
        console.log(`${job.id} ${job.project} ${job.state}`);
        for (const t of ledger.transitions(job.id)) console.log(`  ${new Date(t.at).toISOString()}  ${t.from} → ${t.to}${t.note ? `  (${t.note})` : ''}`);
        console.log(`  attempts: ${ledger.attempts(job.id).map(a => a.role).join(', ') || 'none'}`);
        for (const v of ledger.verdicts(job.id)) console.log(`  ${v.caseId}: ${v.disposition}${v.code ? ` ${v.code} → ${remedy(v.code)}` : ''}`);
      } catch (error) { fail(error); } finally { ledger.close(); }
    });

  test.command('cancel').description('cancel a running job; its coordinator stops within a second').argument('<jobId>').action((jobId: string) => {
    const { ledger } = open();
    try {
      const job = ledger.getJob(OpaqueId.parse(jobId));
      if (!job) throw new Error(`no job ${jobId}`);
      if (TERMINAL_JOB_STATES.includes(job.state)) console.log(`${job.id} already ${job.state}`);
      else { ledger.transition(job.id, 'cancelled', 'cancelled from the CLI'); console.log(`${job.id} cancelled`); }
    } catch (error) { fail(error); } finally { ledger.close(); }
  });

  withManifest(test.command('reset').description('reset a quarantined fixture with the case\'s own reset and ready commands, then release it'))
    .requiredOption('--case <id>', 'case whose fixture commands to run').action(async (o: { manifest: string; case: string }) => {
      const { ledger } = open();
      try {
        const { root, manifest } = loadManifest(o.manifest);
        const [c] = pickCases(manifest, o.case) as [Case];
        for (const step of [c.fixture.reset, c.fixture.ready]) {
          const r = await runProcess(step, { cwd: root, env: cleanEnv(), timeoutMs: c.timing.attemptDeadlineMs });
          if (r.exitCode !== 0) throw new Error(`fixture step failed (exit ${String(r.exitCode)}); the fixture stays quarantined`);
        }
        ledger.clearQuarantine(manifest.project, { resetVerified: true });
        console.log(`${manifest.project}: fixture reset and released`);
      } catch (error) { fail(error); } finally { ledger.close(); }
    });

  withManifest(test.command('mcp').description('serve read-only results to an MCP client over stdio')).action(async (o: { manifest: string }) => {
    const { ledger, store } = open();
    try {
      const abs = path.resolve(o.manifest);
      const manifest: unknown = JSON.parse(readFileSync(abs, 'utf8'));
      const project = Slug.parse((manifest as { project?: unknown }).project);
      await serveStdio({ project, manifest, ledger, store }, versions().outoforder);
    } catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; } finally { ledger.close(); }
  });
}
