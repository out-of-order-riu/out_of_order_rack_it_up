import { VIEWPORT } from './browser.js';
import { parseGuided } from './guided.js';

function requireShape(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('Unsupported Recorder JSON: ' + reason);
}

function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  requireShape(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)), 'unexpected fields or operation');
  return value as Record<string, unknown>;
}

function decode(raw: string) {
  try { return JSON.parse(raw) as unknown; }
  catch { throw new Error('Invalid recording or expectation JSON'); }
}

// Recorder selector alternatives are data only. Never forward a selector to Playwright.
function elementId(selectors: unknown) {
  requireShape(Array.isArray(selectors) && selectors.length <= 12, 'expected selector alternatives');
  const ids = new Set<string>();
  for (const entry of selectors) {
    const selector: unknown = Array.isArray(entry) && entry.length === 1 ? entry[0] : entry;
    requireShape(typeof selector === 'string', 'nested selector or frame');
    if (/^#[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(selector)) ids.add(selector.slice(1));
    else requireShape(/^(aria|xpath|pierce|text)\//.test(selector), 'expected a simple #id');
  }
  requireShape(ids.size === 1, 'expected one unambiguous #id');
  return [...ids][0];
}

export function recordedPlan(url: string, raw: string, expectations: string) {
  requireShape(Buffer.byteLength(raw) <= 65536 && Buffer.byteLength(expectations) <= 8192, 'file too large');
  const flow = fields(decode(raw), ['title','steps']);
  requireShape(typeof flow.title === 'string' && Array.isArray(flow.steps) && flow.steps.length <= 10, 'expected a short flow');
  const steps: unknown[] = [];
  let navigated = false;
  for (const [index, value] of (flow.steps as unknown[]).entries()) {
    requireShape(value && typeof value === 'object' && 'type' in value, 'expected a typed step');
    const type = value.type;
    if (index === 0 && type === 'setViewport') {
      const v = fields(value, ['type','width','height','isMobile','hasTouch','isLandscape','deviceScaleFactor']);
      requireShape(v.width === VIEWPORT.width && v.height === VIEWPORT.height &&
        [v.isMobile,v.hasTouch,v.isLandscape].every(flag => flag === undefined || flag === false) &&
        (v.deviceScaleFactor === undefined || v.deviceScaleFactor === 1),
      'remove viewport emulation or use the fixture viewport');
      continue;
    }
    if (!navigated && type === 'navigate') {
      const nav = fields(value, ['type','url','assertedEvents','target']);
      requireShape(nav.url === url && (nav.target === undefined || nav.target === 'main'), 'navigation must match the fixture');
      if (nav.assertedEvents !== undefined) {
        requireShape(Array.isArray(nav.assertedEvents) && nav.assertedEvents.length === 1, 'navigation metadata');
        const event = fields(nav.assertedEvents[0], ['type','url','title']);
        requireShape(event.type === 'navigation' && event.url === url && typeof event.title === 'string', 'navigation mismatch');
      }
      navigated = true;
      continue;
    }
    requireShape(navigated && (type === 'click' || type === 'change'), 'only initial navigation then click/change supported');
    const item = fields(value, ['type','target','selectors', ...(type === 'click' ? ['offsetX','offsetY','button'] : ['value'])]);
    requireShape(item.target === undefined || item.target === 'main', 'main page only');
    requireShape((item.button === undefined || item.button === 'primary') &&
      [item.offsetX,item.offsetY].every(n => n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= 0)),
    'expected a primary element click');
    const id = elementId(item.selectors);
    steps.push(type === 'click' ? {action:'click',id} : {action:'input',id,value:item.value});
  }
  const assertion = fields(decode(expectations), ['expect','previousText','readOnlySearchForm']);
  return parseGuided(url, JSON.stringify({steps,...assertion}));
}
