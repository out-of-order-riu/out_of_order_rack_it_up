// Run from repository root: node dashboard/test/debounce-cli.mjs
// A search box that sends its request 600 ms after typing (debounce) must still be seen by the scanner.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const out = resolve('runs', 'debounce-test-' + Date.now())
mkdirSync(out, { recursive: true })
const server = createServer((req, res) => {
  if (req.url.startsWith('/api/s')) { res.setHeader('Content-Type', 'text/plain'); return res.end('RESULT') }
  res.setHeader('Content-Type', 'text/html')
  res.end('<!doctype html><html lang="en"><title>Debounce</title><main><label for="q">Search</label><input id="q" type="search">' +
    '<output id="r" role="status"></output></main><script>let t;q.addEventListener("input",()=>{clearTimeout(t);' +
    't=setTimeout(()=>fetch("/api/s?q="+encodeURIComponent(q.value)).then(x=>x.text()).then(v=>{r.textContent=v}),600)})</script></html>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/engine/cli.ts', 'scan', 'http://127.0.0.1:' + server.address().port + '/',
    '--max-depth', '0', '--max-actions', '4', '--out', out], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {})
  const [code] = await once(child, 'exit')
  assert.equal(code, 0)
  const explore = JSON.parse(readFileSync(resolve(out, 'explore.json'), 'utf8'))
  const asyncActions = explore.actions.filter(a => a.async)
  assert.ok(asyncActions.some(a => String(a.requestUrlPattern).includes('/api/s')), 'typing in the box must be recorded as async; actions: ' + JSON.stringify(explore.actions.map(a => [a.label, a.async, a.requestUrlPattern])))
  console.log('Debounced search request observed', out)
} finally { server.close() }
