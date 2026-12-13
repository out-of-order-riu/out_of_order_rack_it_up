import { AxeBuilder } from '@axe-core/playwright';
import type { Browser, Page } from 'playwright';
import { installWebSocketGuard, newContext } from './browser.js';
import { isInScope, isReadOnlyMethod } from './scope.js';

const rules = ['button-name','image-alt','label','link-name','document-title','html-has-lang'];

export type Accessibility = {
  source: 'axe-core';
  status: 'completed' | 'inconclusive';
  version?: string;
  rules: string[];
  incomplete: number;
  violations: {id:string; impact:string|null; count:number; targets:string[]}[];
  /** Where axe ran. Absent in older reports, which always audited the guided workflow's final state. */
  scope?: 'page-load' | 'workflow-final-state';
  /** Selected rules that passed with no violation or undecided element, rules axe could not decide, and rules with nothing to check. */
  passed?: string[];
  incompleteRules?: string[];
  inapplicable?: number;
  /** Why an inconclusive audit has no result. */
  reason?: 'navigation-failed' | 'page-redirected' | 'not-html' | 'axe-failed';
};

export type ModuleStatus = 'completed' | 'partial' | 'unsupported' | 'inconclusive' | 'failed' | 'not-requested';
export type Modules = Record<'workflow' | 'reliability' | 'accessibility', {status: ModuleStatus; reason?: string}>;

export function pendingAudit(): Accessibility {
  return {source:'axe-core',status:'inconclusive',rules:[...rules],incomplete:0,violations:[]};
}

export function accessibilityModule(audit?: Accessibility): Modules['accessibility'] {
  if (!audit) return {status:'not-requested'};
  if (audit.status === 'completed') return audit.incomplete ? {status:'partial',reason:'axe-incomplete-checks'} : {status:'completed'};
  if (audit.reason === 'not-html') return {status:'unsupported',reason:audit.reason};
  return {status:audit.reason === 'navigation-failed' ? 'failed' : 'inconclusive', reason:audit.reason ?? 'not-run'};
}

// Runs in a guided replay (workflow-final-state) or on a freshly loaded page (page-load).
export async function auditPage(page: Page, scope: NonNullable<Accessibility['scope']> = 'workflow-final-state'): Promise<Accessibility> {
  const result = {...pendingAudit(), scope};
  let timer: NodeJS.Timeout | undefined;
  try {
    const scan = new AxeBuilder({page}).setLegacyMode(true)
      .options({iframes:false}).withRules(rules).analyze();
    const data = await Promise.race([scan, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { reject(new Error('axe timeout')); }, 5000);
    })]);
    const violations = data.violations.map(({id, impact, nodes}) => ({
      id, impact:impact ?? null, count:nodes.length,
      targets:nodes.slice(0,20).map(node => node.target.flat().join(' >> ').slice(0,240)),
    }));
    // axe lists a rule under passes if any element passed; "passed" here means no violation and nothing undecided.
    const open = new Set([...data.violations, ...data.incomplete].map(r => r.id));
    return {...result, status:'completed', version:data.testEngine.version,
      incomplete:data.incomplete.length, violations,
      passed:data.passes.map(r => r.id).filter(id => !open.has(id)), incompleteRules:data.incomplete.map(r => r.id),
      inapplicable:data.inapplicable.length};
  } catch {
    return {...result, reason:'axe-failed'};
  } finally { clearTimeout(timer); }
}

// Client-rendered apps are an empty shell at the load event, so wait for the network and DOM to go quiet first.
// shortcut: stops after 5s of network plus 3s of DOM changes and misses content that appears after a longer pause; raise the limits if needed.
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle', {timeout:5000}).catch(() => undefined);
  let last = -1;
  for (let i = 0; i < 10; i += 1) {
    const count = Number(await page.evaluate('document.getElementsByTagName("*").length').catch(() => last));
    if (count === last) return;
    last = count;
    await page.waitForTimeout(300);
  }
}

/**
 * Audits one authorized page without any guided workflow. The context blocks out-of-scope
 * requests and every non-read-only request, matching the scanner and runner.
 */
export async function auditUrl(browser: Browser, url: string, origin: string, storageState?: string): Promise<Accessibility> {
  const context = await newContext(browser, storageState);
  try {
    await installWebSocketGuard(context, origin, false);
    await context.route('**/*', async (route) => {
      const request = route.request();
      const blocked = (/^https?:\/\//i.test(request.url()) && !isInScope(request.url(), origin)) ||
        !isReadOnlyMethod(request.method());
      await (blocked ? route.abort('blockedbyclient') : route.continue()).catch(() => undefined);
    });
    const page = await context.newPage();
    const response = await page.goto(url, {waitUntil:'load', timeout:10_000}).catch(() => null);
    if (!response?.ok()) return {...pendingAudit(), scope:'page-load', reason:'navigation-failed'};
    if (!/html/i.test(response.headers()['content-type'] ?? '')) return {...pendingAudit(), scope:'page-load', reason:'not-html'};
    await settle(page);
    // A login or other redirected document is not evidence about the requested page.
    if (page.url() !== new URL(url).href) return {...pendingAudit(),scope:'page-load',reason:'page-redirected'};
    return await auditPage(page, 'page-load');
  } finally { await context.close().catch(() => undefined); }
}
