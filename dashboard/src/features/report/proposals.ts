type Entry = Record<string, unknown>;
export type Proposal = {
  target: string;
  action: 'input' | 'click' | 'page';
  id: string;
  path?: string;
  form: boolean;
  changed: boolean;
  source: string;
};

// Imported observations are untrusted. Never copy labels, values, queries or raw selectors.
export function proposals(base: string, actions: Entry[], pages: unknown) {
  const origin = new URL(base).origin;
  const local = (url: unknown): url is string => typeof url === 'string' &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/[A-Za-z0-9_/-]*$/.test(url) &&
    url.startsWith(origin + '/') && url.length <= 2048;
  const known = Array.isArray(pages) && pages.length > 0;
  const views = new Set<string>(Array.isArray(pages) ? pages.filter(local) : []);
  const unique = new Map<string, Proposal>();
  const manual = new Map<string, number>();
  function skip(reason: string) { manual.set(reason, (manual.get(reason) ?? 0) + 1); }
  let navigation = 0, duplicates = 0;
  actions.forEach((item, index) => {
    const target = item.pageUrl;
    if (local(target)) views.add(target);
    if (item.kind === 'link') { navigation++; return; }
    if (!local(target)) return skip('Requires a simple 127.0.0.1 page with port');
    if (item.probeStatus === 'failed') return skip('Probe failed');
    if (item.prefix) return skip('Requires setup steps');
    if (typeof item.selector !== 'string' || !/^#[A-Za-z][\w-]{0,63}$/.test(item.selector))
      return skip('No simple control ID');
    const signal = item.observation as Entry | undefined;
    if (!signal || item.probeStatus !== 'completed') return skip('Missing probe details · rescan');
    if (signal.navigated !== false) return skip('View changed · inspect destination manually');
    const input = item.kind === 'input' && (signal.control === 'input' || signal.control === 'search-form');
    if (!input && !(item.kind === 'click' && signal.control === 'button'))
      return skip('Unsupported control or form');
    const path = item.async === true && item.httpMethod === 'GET' && signal.requests === 1 &&
      typeof item.requestUrlPattern === 'string' && /^\/[A-Za-z0-9_-][A-Za-z0-9_/-]{0,127}$/.test(item.requestUrlPattern)
      ? item.requestUrlPattern : undefined;
    if (item.async && item.httpMethod !== 'GET') return skip('Not a read-only GET');
    if (!path && signal.textChanged !== true) return skip('No text transition or single supported GET');
    const key = target + ' ' + item.selector;
    if (unique.has(key)) { duplicates++; return; }
    unique.set(key,{target,action:input?'input':'click',id:item.selector.slice(1),path,
      form:signal.control === 'search-form',changed:signal.textChanged === true,source:'explore.json · action '+(index+1)});
  });
  const rank = (p:Proposal) => Number(p.changed)*2 + Number(!!p.path);
  const ranked = [...unique.values()].sort((a,b)=>rank(b)-rank(a));
  const options = ranked.slice(0,12);
  for (const target of [...views].slice(0,12)) options.push({target,action:'page',id:'',form:false,changed:false,source:'explore.json · source page'});
  return {options, manual:[...manual], navigation, duplicates, views:views.size,
    candidates:known ? ranked.length : undefined,
    getCandidates:known ? ranked.filter(item=>item.path).length : undefined};
}
