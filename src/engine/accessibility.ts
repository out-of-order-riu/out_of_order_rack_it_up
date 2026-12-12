import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from 'playwright';

const rules = ['button-name','image-alt','label','link-name','document-title','html-has-lang'];

export type Accessibility = {
  source: 'axe-core';
  status: 'completed' | 'inconclusive';
  version?: string;
  rules: string[];
  incomplete: number;
  violations: {id:string; impact:string|null; count:number; targets:string[]}[];
};

export function pendingAudit(): Accessibility {
  return {source:'axe-core',status:'inconclusive',rules:[...rules],incomplete:0,violations:[]};
}

// Only used in a separate, unperturbed, read-only guided context.
export async function auditPage(page: Page): Promise<Accessibility> {
  const result = pendingAudit();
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
    return {...result, status:'completed', version:data.testEngine.version,
      incomplete:data.incomplete.length, violations};
  } catch {
    return result;
  } finally { clearTimeout(timer); }
}
