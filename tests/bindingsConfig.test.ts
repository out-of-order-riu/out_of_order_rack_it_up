import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Journey, RunResult } from '../src/contracts.js';
import type { DetectionReport } from '../src/detect/engine.js';
import {
  compileInputOutputBinding,
  loadBindingsFile,
  parseBindingsConfig,
} from '../src/detect/bindingsConfig.js';
import { evaluateSingleRunInvariants } from '../src/detect/compare.js';

const ROOT_DIR = resolve(import.meta.dirname, '..');

function makeJourney(overrides: Partial<Journey> = {}): Journey {
  return {
    id: 'journey-rapid-reinput-act-1-search',
    name: 'Rapid re-input on #search',
    pageUrl: 'http://127.0.0.1:5173/shop',
    template: 'rapid-reinput',
    priority: 100,
    steps: [
      { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
      { action: 'input', selector: '#search', value: 're', label: '#search' },
      { action: 'input', selector: '#search', value: 'react', delayMs: 40, label: '#search' },
    ],
    ...overrides,
  };
}

function makeRunResult(overrides: Partial<RunResult> = {}): RunResult {
  return {
    journeyId: 'journey-rapid-reinput-act-1-search',
    perturbation: { kind: 'reorder', deliveryOrder: [1, 0] },
    finalUrl: 'http://127.0.0.1:5173/shop',
    visibleText: 'Results for “re”',
    domHtml: '<p id="rendered-query" data-query="re">Results for “re”</p>',
    apiState: {},
    consoleErrors: [],
    requestTimeline: [],
    screenshotPath: 'runs/test/shot.png',
    durationMs: 250,
    ...overrides,
  };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveStop) => {
    const done = (): void => {
      resolveStop();
    };
    child.once('exit', done);
    if (process.platform === 'win32' && child.pid !== undefined) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
      }).on('error', () => {
        child.kill();
      });
    } else {
      child.kill('SIGTERM');
    }
    setTimeout(() => {
      done();
    }, 5000);
  });
}

async function startDemoShopServer(options: {
  fixed: boolean;
  searchDelay?: string;
}): Promise<{ origin: string; close: () => Promise<void> }> {
  const serverPath = resolve(ROOT_DIR, 'demo-app', 'src', 'server.mjs');
  const child = spawn(process.execPath, [serverPath], {
    cwd: resolve(ROOT_DIR, 'demo-app'),
    env: {
      ...process.env,
      PORT: '0',
      FIXED: options.fixed ? '1' : '0',
      SEARCH_DELAY: options.searchDelay ?? '',
    },
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const origin = await new Promise<string>((resolveOrigin, rejectOrigin) => {
    let buffer = '';
    const timer = setTimeout(() => {
      rejectOrigin(new Error(`Timed out waiting for demo server startup: ${buffer}`));
    }, 10_000);

    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8');
      const match = /http:\/\/127\.0\.0\.1:\d+/.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolveOrigin(match[0]);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('error', (err) => {
      clearTimeout(timer);
      rejectOrigin(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      rejectOrigin(new Error(`Demo server exited early (${String(code)}): ${buffer}`));
    });
  });

  return {
    origin,
    close: () => stopChild(child),
  };
}

async function runCliScan(args: string[]): Promise<{ code: number | null; output: string }> {
  const tsxCli = resolve(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const cliSource = resolve(ROOT_DIR, 'src', 'engine', 'cli.ts');
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [tsxCli, cliSource, ...args], {
      cwd: ROOT_DIR,
      env: process.env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.once('error', rejectRun);
    child.once('close', (code) => {
      resolveRun({ code, output });
    });
  });
}

describe('declarative semantic bindings config', () => {
  it('loads and compiles the reviewed Paper & Grain search bindings file', async () => {
    const bindings = await loadBindingsFile(resolve(ROOT_DIR, 'demo-app', 'outoforder.bindings.json'));
    expect(bindings).toHaveLength(1);
    const binding = bindings[0];
    expect(binding?.id).toBe('demo-shop-search-results');

    const shopJourney = makeJourney();
    const homeJourney = makeJourney({
      pageUrl: 'http://127.0.0.1:5173/',
      steps: [
        { action: 'goto', url: 'http://127.0.0.1:5173/' },
        { action: 'input', selector: '#search', value: 're', label: '#search' },
        { action: 'input', selector: '#search', value: 'react', delayMs: 40, label: '#search' },
      ],
    });

    expect(binding?.appliesTo?.(shopJourney)).toBe(true);
    expect(binding?.appliesTo?.(homeJourney)).toBe(true);

    const staleEval = evaluateSingleRunInvariants(
      makeRunResult({
        domHtml: '<p data-query="re" id="rendered-query">Results for “re”</p>',
      }),
      shopJourney,
      bindings,
    );
    expect(staleEval.violated).toBe(true);
    expect(staleEval.violatedInvariants).toEqual(['input-output-binding:demo-shop-search-results']);
    expect(staleEval.renderedValue).toBe('re');
    expect(staleEval.expectedLatestValue).toBe('react');

    const cleanEval = evaluateSingleRunInvariants(
      makeRunResult({
        domHtml: '<p id="rendered-query" data-query="react">Results for “react”</p>',
      }),
      shopJourney,
      bindings,
    );
    expect(cleanEval.violated).toBe(false);
  });

  it('scopes bindings strictly by controlSelector, controlLabel, template, pagePaths, and single-control steps', () => {
    const parsed = parseBindingsConfig({
      version: 1,
      inputOutputBindings: [
        {
          id: 'scoped-search',
          description: 'Scoped search binding',
          match: {
            templates: ['rapid-reinput'],
            controlSelector: '#search',
            controlLabel: 'Search products',
            pagePaths: ['/shop'],
          },
          extract: {
            kind: 'dom-attribute',
            selector: '#rendered-query',
            attribute: 'data-query',
          },
        },
      ],
    });
    const spec = parsed.inputOutputBindings[0];
    expect(spec).toBeDefined();
    if (!spec) return;
    const binding = compileInputOutputBinding(spec);

    expect(
      binding.appliesTo?.(
        makeJourney({
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
            { action: 'input', selector: '#search', value: 're', label: 'Search products' },
            { action: 'input', selector: '#search', value: 'react', label: 'Search products' },
          ],
        }),
      ),
    ).toBe(true);

    // Wrong selector
    expect(
      binding.appliesTo?.(
        makeJourney({
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
            { action: 'input', selector: '#other', value: 're', label: 'Search products' },
            { action: 'input', selector: '#other', value: 'react', label: 'Search products' },
          ],
        }),
      ),
    ).toBe(false);

    // Wrong label
    expect(
      binding.appliesTo?.(
        makeJourney({
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
            { action: 'input', selector: '#search', value: 're', label: 'Other input' },
            { action: 'input', selector: '#search', value: 'react', label: 'Other input' },
          ],
        }),
      ),
    ).toBe(false);

    // Multi-control journey mixing #search and #coupon must not apply
    expect(
      binding.appliesTo?.(
        makeJourney({
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
            { action: 'input', selector: '#search', value: 're', label: 'Search products' },
            { action: 'input', selector: '#coupon', value: 'SAVE10', label: 'Coupon' },
          ],
        }),
      ),
    ).toBe(false);

    // Wrong pagePath
    expect(
      binding.appliesTo?.(
        makeJourney({
          pageUrl: 'http://127.0.0.1:5173/checkout',
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/checkout' },
            { action: 'input', selector: '#search', value: 're', label: 'Search products' },
            { action: 'input', selector: '#search', value: 'react', label: 'Search products' },
          ],
        }),
      ),
    ).toBe(false);

    // Wrong template
    expect(
      binding.appliesTo?.(
        makeJourney({
          template: 'repeat-click',
          steps: [
            { action: 'goto', url: 'http://127.0.0.1:5173/shop' },
            { action: 'input', selector: '#search', value: 're', label: 'Search products' },
            { action: 'input', selector: '#search', value: 'react', label: 'Search products' },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('supports dom-text, url-param, and api-field extractors safely', () => {
    const parsed = parseBindingsConfig({
      version: 1,
      inputOutputBindings: [
        {
          id: 'text-binding',
          description: 'DOM text',
          match: { controlSelector: '#q' },
          extract: { kind: 'dom-text', selector: '#status' },
        },
        {
          id: 'url-binding',
          description: 'URL query param',
          match: { controlSelector: '#q' },
          extract: { kind: 'url-param', param: 'tab' },
        },
        {
          id: 'api-binding',
          description: 'API probe field',
          match: { controlSelector: '#q' },
          extract: { kind: 'api-field', probe: '/api/state', path: ['nested', 'selected'] },
        },
      ],
    });

    const [textBinding, urlBinding, apiBinding] = parsed.inputOutputBindings.map(compileInputOutputBinding);
    const run = makeRunResult({
      domHtml: '<div id="status">  react  </div>',
      finalUrl: 'http://127.0.0.1:5173/shop?tab=notebooks',
      apiState: {
        '/api/state': { nested: { selected: 'alpha' } },
      },
    });

    expect(textBinding?.extractRenderedValue(run)).toBe('react');
    expect(urlBinding?.extractRenderedValue(run)).toBe('notebooks');
    expect(apiBinding?.extractRenderedValue(run)).toBe('alpha');
    expect(textBinding?.extractRenderedValue(makeRunResult({ domHtml: '<div id="status">   </div>' }))).toBeUndefined();
  });

  it('rejects malformed, unknown-property, duplicate-id, invalid-selector, and prototype-path configs', async () => {
    expect(() => parseBindingsConfig([])).toThrow(/root must be a JSON object/);
    expect(() => parseBindingsConfig({ version: 2, inputOutputBindings: [] })).toThrow(/"version" must be 1/);
    expect(() => parseBindingsConfig({ version: 1, inputOutputBindings: [], extra: true })).toThrow(/unsupported property "extra"/);
    expect(() =>
      parseBindingsConfig({
        version: 1,
        inputOutputBindings: [
          {
            id: 'bad id with spaces',
            description: 'desc',
            match: { controlSelector: '#search' },
            extract: { kind: 'dom-text', selector: '#out' },
          },
        ],
      }),
    ).toThrow(/\.id/);
    expect(() =>
      parseBindingsConfig({
        version: 1,
        inputOutputBindings: [
          {
            id: 'a',
            description: 'first',
            match: { controlSelector: '#search', pagePath: ['/shop'] },
            extract: { kind: 'dom-text', selector: '#out' },
          },
        ],
      }),
    ).toThrow(/unsupported property "pagePath"/);
    expect(() =>
      parseBindingsConfig({
        version: 1,
        inputOutputBindings: [
          {
            id: 'a',
            description: 'first',
            match: { controlSelector: '[unclosed' },
            extract: { kind: 'dom-text', selector: '#out' },
          },
        ],
      }),
    ).toThrow(/invalid CSS selector/);
    expect(() =>
      parseBindingsConfig({
        version: 1,
        inputOutputBindings: [
          {
            id: 'a',
            description: 'first',
            match: { controlSelector: '#search' },
            extract: { kind: 'api-field', probe: '/api/s', path: ['__proto__'] },
          },
        ],
      }),
    ).toThrow(/forbidden property segment/);
    expect(() =>
      parseBindingsConfig({
        version: 1,
        inputOutputBindings: [
          {
            id: 'dup',
            description: 'one',
            match: { controlSelector: '#search' },
            extract: { kind: 'dom-text', selector: '#out' },
          },
          {
            id: 'dup',
            description: 'two',
            match: { controlSelector: '#search' },
            extract: { kind: 'dom-text', selector: '#out2' },
          },
        ],
      }),
    ).toThrow(/duplicate binding id/);

    const tempDir = await mkdtemp(join(tmpdir(), 'ooo-bindings-unit-'));
    try {
      const oversizePath = join(tempDir, 'oversize.json');
      await writeFile(oversizePath, ' '.repeat(1024 * 1024 + 8), 'utf8');
      await expect(loadBindingsFile(oversizePath)).rejects.toThrow(/exceeds/);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('CLI --bindings real-browser integration against Paper & Grain', () => {
  it('fails closed with exit code 1 before launching browser on invalid --bindings file', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'ooo-bindings-cli-err-'));
    try {
      const badConfigPath = join(tempDir, 'bad.json');
      const outDir = join(tempDir, 'scan-out');
      await writeFile(badConfigPath, JSON.stringify({ version: 1, inputOutputBindings: [], unknown: 1 }), 'utf8');

      const res = await runCliScan([
        'scan',
        'http://127.0.0.1:59999/shop',
        '--detect',
        '--bindings',
        badConfigPath,
        '--out',
        outDir,
      ]);

      expect(res.code).toBe(1);
      expect(res.output).toContain('Invalid bindings config');
      expect(existsSync(join(outDir, 'scope.json'))).toBe(false);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('confirms bound stale search on buggy demo (3/3), keeps unbound search suspected, and reports 0 search violations on fixed demo', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'ooo-bindings-cli-e2e-'));
    const bindingsPath = resolve(ROOT_DIR, 'demo-app', 'outoforder.bindings.json');
    try {
      // 1. Buggy demo, default timing, WITH --bindings -> CONFIRMED (perturbation-induced) 3/3
      const buggyDefault = await startDemoShopServer({ fixed: false, searchDelay: '' });
      try {
        const outBoundBuggy = join(tempDir, 'buggy-bound-default');
        const resBound = await runCliScan([
          'scan',
          `${buggyDefault.origin}/shop`,
          '--detect',
          '--max-depth',
          '0',
          '--max-actions',
          '6',
          '--bindings',
          bindingsPath,
          '--out',
          outBoundBuggy,
        ]);
        expect(resBound.code).toBe(0);
        const boundReport = JSON.parse(
          await readFile(join(outBoundBuggy, 'detection-report.json'), 'utf8'),
        ) as DetectionReport;
        const confirmedSearch = boundReport.confirmedFindings.find(
          (f) => f.type === 'race-reorder',
        );
        expect(confirmedSearch).toBeDefined();
        expect(confirmedSearch?.verdict).toBe('CONFIRMED');
        expect(confirmedSearch?.violatedInvariants).toEqual([
          'input-output-binding:demo-shop-search-results',
        ]);
        expect(confirmedSearch?.violationOrigin).toBe('perturbation-induced');
        expect(confirmedSearch?.reproductions).toEqual({ passed: 3, total: 3 });
        expect(confirmedSearch?.failingOrder).toMatchObject({
          kind: 'reorder',
          deliveryOrder: [1, 0],
        });

        // 2. Buggy demo WITHOUT --bindings -> unassisted black-box keeps race-reorder SUSPECTED only
        const outUnboundBuggy = join(tempDir, 'buggy-unbound');
        const resUnbound = await runCliScan([
          'scan',
          `${buggyDefault.origin}/shop`,
          '--detect',
          '--max-depth',
          '0',
          '--max-actions',
          '6',
          '--out',
          outUnboundBuggy,
        ]);
        expect(resUnbound.code).toBe(0);
        const unboundReport = JSON.parse(
          await readFile(join(outUnboundBuggy, 'detection-report.json'), 'utf8'),
        ) as DetectionReport;
        expect(unboundReport.confirmedFindings.some((f) => f.type === 'race-reorder')).toBe(false);
        const suspectedSearch = unboundReport.suspectedFindings.find(
          (f) => f.type === 'race-reorder',
        );
        expect(suspectedSearch).toBeDefined();
        expect(suspectedSearch?.verdict).toBe('SUSPECTED');
        expect(suspectedSearch?.violatedInvariants ?? []).toEqual([]);
      } finally {
        await buggyDefault.close();
      }

      // 3. Fixed demo (even with slow 're' delay) WITH --bindings -> 0 search violations
      const fixedSlow = await startDemoShopServer({ fixed: true, searchDelay: 'short-slower' });
      try {
        const outBoundFixed = join(tempDir, 'fixed-bound-slow');
        const resFixed = await runCliScan([
          'scan',
          `${fixedSlow.origin}/shop`,
          '--detect',
          '--max-depth',
          '0',
          '--max-actions',
          '6',
          '--bindings',
          bindingsPath,
          '--out',
          outBoundFixed,
        ]);
        expect(resFixed.code).toBe(0);
        const fixedReport = JSON.parse(
          await readFile(join(outBoundFixed, 'detection-report.json'), 'utf8'),
        ) as DetectionReport;
        expect(
          fixedReport.confirmedFindings.some(
            (f) =>
              f.type === 'race-reorder' ||
              (f.violatedInvariants ?? []).includes('input-output-binding:demo-shop-search-results'),
          ),
        ).toBe(false);
        expect(fixedReport.suspectedFindings.some((f) => f.type === 'race-reorder')).toBe(false);
      } finally {
        await fixedSlow.close();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 180_000);
});
