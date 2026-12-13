// Run from repository root: node dashboard/test/hash-route-cli.mjs
// A hash-routed SPA that renders its route late must still be checkable at the route URL.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const out = resolve('runs', 'hash-route-test-' + Date.now())
mkdirSync(out, { recursive: true })
const html = '<!doctype html><html lang="en"><title>Hash</title><main id="app"></main><script>' +
  'function route(){const h=location.hash;app.innerHTML="";setTimeout(()=>{if(h!=="#/songs"||localStorage.fixture!=="synthetic"){app.textContent="Home";return}' +
  'app.innerHTML="<label for=q>Find</label><input id=q type=search><output id=result role=status></output>";' +
  'q.addEventListener("input",()=>fetch("/api/songs?q="+encodeURIComponent(q.value)).then(r=>r.text()).then(t=>{result.textContent=t}))},4500)}' +
  'addEventListener("hashchange",route);route()</script>'
const server = createServer((req, res) => {
  if (req.url.startsWith('/api/songs')) { res.setHeader('Content-Type', 'text/plain'); return res.end('Found ' + new URL(req.url, 'http://x').searchParams.get('q')) }
  res.setHeader('Content-Type', 'text/html'); res.end(html)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port

const session = mkdtempSync(resolve(tmpdir(), 'hash-session-'))
const state = resolve(session, 'state.json')
async function guided(url, workflow) {
  const exp = resolve(out, 'exp.json')
  writeFileSync(exp, JSON.stringify(workflow))
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/engine/cli.ts', 'guided', url, '--workflow', exp, '--storage-state', state, '--authorized-local-qa'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.on('data', c => stdout += c)
  child.stderr.on('data', () => {})
  const [code] = await once(child, 'exit')
  const dir = stdout.split(/\s+\{/)[0].trim().split('\n').at(-1)
  let report
  try { report = JSON.parse(readFileSync(resolve(dir, 'detection-report.json'), 'utf8')) } catch { /* refused */ }
  return { code, report }
}
const flow = text => ({ steps: [{ action: 'input', id: 'q', value: 'ab' }], expect: { path: '/api/songs', id: 'result', text }, readOnlySearchForm: true })
try {
  writeFileSync(state, JSON.stringify({ cookies: [], origins: [
    { origin: base, localStorage: [{ name: 'fixture', value: 'synthetic' }] }
  ] }))
  const ok = await guided(base + '/#/songs', flow('Found ab'))
  assert.equal(ok.report?.modules.workflow.status, 'completed', JSON.stringify(ok.report?.modules))
  assert.equal(ok.report.workflow.observed, 3)
  const wrong = await guided(base + '/#/songs', flow('Found zz'))
  assert.notEqual(wrong.report?.modules.workflow.status, 'completed')
  console.log('Hash route checks passed', out)
} finally { server.close(); rmSync(session, { recursive: true, force: true }) }
