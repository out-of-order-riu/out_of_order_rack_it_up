import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Synthetic unfamiliar-app architectures. Every route is /<healthy|buggy>/<pattern>.
 * Expectations live in the tests, written from the stated user contract, not from this markup.
 */
const page = (body: string, title = 'Fixture'): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${body}</main></body></html>`;

const labeled = '<label for="q">Search</label><input id="q" type="search">';

const bodies = (buggy: boolean): Record<string, string> => ({
  // 1. Client-side filtering, no network request at all.
  filter: page(`${labeled}<output id="out" role="status">Ready</output><script>
    q.addEventListener('input',()=>{out.textContent=${buggy ? "'Filtered'" : "q.value==='xy'?'No matches':'Filtered'"}})</script>`),
  // 2. Debounced GET search with cancellation of the superseded request.
  debounce: page(`${labeled}<output id="out" role="status"></output><script>
    let t,c;q.addEventListener('input',()=>{clearTimeout(t);c&&c.abort();t=setTimeout(async()=>{
      c=new AbortController();const v=q.value;
      const r=await fetch('/api/s?q='+encodeURIComponent(v),{signal:c.signal}).then(r=>r.text()).catch(()=>null);
      if(r!==null)out.textContent=${buggy ? "r.slice(0,7)" : 'r'}},400)})</script>`),
  // 3. Overlapping GET searches; the buggy page renders whichever response arrives last.
  overlap: page(`${labeled}<output id="answer" role="status"></output><script>
    q.oninput=async()=>{const v=q.value;const r=await fetch('/items?term='+v+'&seed='+Date.now());const t=await r.text();
      ${buggy ? '' : 'if(v!==q.value)return;'}answer.textContent=t}</script>`),
  // 4. The input element is replaced after first render; the buggy page loses its handler.
  replace: page(`<div id="host">${labeled}</div><output id="out" role="status"></output><script>
    const wire=()=>q.addEventListener('input',async()=>{out.textContent=await fetch('/api/s?q='+encodeURIComponent(q.value)).then(r=>r.text())});
    wire();setTimeout(()=>{host.innerHTML='${labeled}';${buggy ? '' : 'wire();'}},500)</script>`),
  // 5. Loading indicator, then a visible result. The buggy page never recovers when the request fails.
  loading: page(`<button id="go">Load</button><output id="out" role="status">Idle</output><script>
    go.onclick=async()=>{out.textContent='Loading…';
      ${buggy ? "const r=await fetch('/api/l').then(r=>r.json());out.textContent='Loaded '+r.items+' items'"
        : "try{const r=await fetch('/api/l').then(r=>r.json());out.textContent='Loaded '+r.items+' items'}catch{out.textContent='Could not load'}"}}</script>`),
  // 6. Same-origin read-only GET form (healthy) versus a POST form (outside the contract).
  form: page(`<form method="${buggy ? 'post' : 'get'}" action="/submit">${labeled}</form>
    <output id="out" role="status"></output><script>
    q.addEventListener('input',async()=>{out.textContent=await fetch('/api/s?q='+encodeURIComponent(q.value)).then(r=>r.text())})</script>`),
  // 7. Accessible versus deliberately inaccessible controls.
  a11y: buggy
    ? page('<input id="q" type="text"><button id="go"></button><img src="/x.png">', 'A11y')
    : page(`${labeled}<button id="go">Go</button><img src="/x.png" alt="Logo">`, 'A11y'),
  // 8. Navigation-heavy page with one meaningful control after forty links.
  nav: page(`${Array.from({ length: 40 }, (_, i) => `<a href="/${buggy ? 'buggy' : 'healthy'}/nav${i}">Section ${i}</a>`).join(' ')}
    ${labeled}<output id="out" role="status"></output><script>
    q.addEventListener('input',async()=>{out.textContent=await fetch('/api/s?q='+encodeURIComponent(q.value)).then(r=>r.text())})</script>`),
  // 9. Many inert buttons precede the one control that triggers a request (limited discovery budget).
  buttons: page(`${Array.from({ length: 30 }, (_, i) => `<button class="b${i}" onclick="this.dataset.on='1'">Tab ${i}</button>`).join(' ')}
    ${labeled}<output id="out" role="status"></output><script>
    q.addEventListener('input',async()=>{out.textContent=await fetch('/api/s?q='+encodeURIComponent(q.value)).then(r=>r.text())})</script>`),
  // 10. Client-routed page whose control only exists seconds after load.
  slowroute: page(`<div id="app">Loading app</div><output id="out" role="status"></output><script>
    setTimeout(()=>{app.innerHTML='${labeled}';q.addEventListener('input',async()=>{out.textContent=await fetch('/api/s?q='+encodeURIComponent(q.value)).then(r=>r.text())})},4500)</script>`),
});

export interface MatrixServer { url: string; requests: string[]; close(): Promise<void>; }

export async function startMatrixServer(): Promise<MatrixServer> {
  const requests: string[] = [];
  const server: Server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/s') { res.setHeader('Content-Type', 'text/plain'); return void res.end('Found ' + (url.searchParams.get('q') ?? '')); }
    if (url.pathname === '/items') { res.setHeader('Content-Type', 'text/plain'); return void res.end(url.searchParams.get('term') === 'red' ? 'Ruby' : 'Ocean'); }
    if (url.pathname === '/api/l') {
      res.setHeader('Content-Type', 'application/json');
      return void setTimeout(() => res.end('{"items":3}'), 700);
    }
    const match = /^\/(healthy|buggy)\/([a-z0-9]+)$/.exec(url.pathname);
    const body = match && (bodies(match[1] === 'buggy')[match[2] ?? ''] ?? (match[2]?.startsWith('nav') ? page('<p>Section</p>') : undefined));
    res.statusCode = body ? 200 : 404;
    res.setHeader('Content-Type', 'text/html');
    res.end(body ?? 'not found');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => { server.close(() => { r(); }); }) };
}
