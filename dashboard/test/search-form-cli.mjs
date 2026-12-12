// Run from repository root: node dashboard/test/search-form-cli.mjs
// Read-only search inputs inside HTML forms, enabled only by an explicit readOnlySearchForm declaration.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'

const out = resolve('runs', 'search-form-test-' + Date.now())
mkdirSync(out, { recursive: true })
const requests = []
const script = '<script>q.addEventListener("input",()=>fetch("/api/search?q="+encodeURIComponent(q.value))' +
  '.then(r=>r.text()).then(t=>{result.textContent=t}))</script>'
const page = (form, extra = '') => '<!doctype html><html lang="en"><title>Search</title><main>' + form +
  '<label for="q">Search</label><output id="result" role="status"></output></main>' + script
const forms = {
  get: '<form method="get" action="/submit"><label for="q">Search</label><input id="q" type="search"><button id="go">Go</button></form>',
  post: '<form method="post" action="/submit"><label for="q">Search</label><input id="q" type="search"><button id="go">Go</button></form>',
  cross: '<form method="get" action="http://127.0.0.1:1/submit"><label for="q">Search</label><input id="q" type="search"></form>',
  password: '<form method="get" action="/submit"><label for="q">Search</label><input id="q" type="search"><input type="password" aria-label="pw"></form>',
}
const server = createServer((req, res) => {
  requests.push(req.method + ' ' + req.url)
  if (req.url.startsWith('/api/search')) { res.setHeader('Content-Type', 'text/plain'); return res.end('RESULT ' + new URL(req.url, 'http://x').searchParams.get('q')) }
  res.setHeader('Content-Type', 'text/html')
  res.end(page(forms[req.url.slice(1)] ?? '<p>none</p>').replace('<label for="q">Search</label><output', '<output'))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port

const recording = path => ({ title: 'search', steps: [
  { type: 'setViewport', width: 1280, height: 800 },
  { type: 'navigate', url: base + path, assertedEvents: [{ type: 'navigation', url: base + path, title: 'Search' }] },
  { type: 'click', target: 'main', selectors: [['#q']], offsetX: 5, offsetY: 5 },
  { type: 'change', target: 'main', selectors: [['#q']], value: 'abc' },
] })
const expectation = declared => ({ expect: { path: '/api/search', id: 'result', text: 'RESULT abc' }, ...(declared ? { readOnlySearchForm: true } : {}) })

async function guided(path, { declared, workflow }) {
  const rec = resolve(out, 'rec.json'), exp = resolve(out, 'exp.json')
  writeFileSync(rec, JSON.stringify(recording(path)))
  writeFileSync(exp, JSON.stringify(workflow ?? expectation(declared)))
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/engine/cli.ts', 'guided', base + path,
    ...(workflow ? [] : ['--recording', rec]), '--workflow', exp, '--authorized-local-qa'], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.on('data', c => stdout += c)
  child.stderr.on('data', () => {})
  const [code] = await once(child, 'exit')
  const dir = stdout.split(/\s+\{/)[0].trim().split('\n').at(-1)
  let report
  try { report = JSON.parse(readFileSync(resolve(dir, 'detection-report.json'), 'utf8')) } catch { /* refused before any report */ }
  return { code, report }
}

try {
  // Positive: declared contract, same-origin GET form, focus click + input.
  const ok = await guided('/get', { declared: true })
  assert.equal(ok.code, 0)
  assert.equal(ok.report.workflow.observed, 3)
  assert.equal(ok.report.modules.workflow.status, 'completed')

  // Negative: the same flow without the declaration is still refused (previous behavior preserved).
  const undeclared = await guided('/get', { declared: false })
  assert.equal(undeclared.code, 2)
  assert.equal(undeclared.report.modules.workflow.status, 'unsupported')

  // Negative: POST form, cross-origin action and password-bearing form stay refused even when declared.
  for (const name of ['post', 'cross', 'password']) {
    const refused = await guided('/' + name, { declared: true })
    assert.equal(refused.code, 2, name)
    assert.equal(refused.report.modules.workflow.status, 'unsupported', name)
  }

  // Negative: submit buttons are never supported, even in a declared GET form.
  const submit = await guided('/get', { workflow: { steps: [{ action: 'click', id: 'go' }], expect: { path: '/submit', id: 'result', text: 'x' }, readOnlySearchForm: true } })
  assert.equal(submit.code, 2)
  assert.equal(submit.report.modules.workflow.status, 'unsupported')

  // The declaration must be exactly true.
  const bad = await guided('/get', { workflow: { steps: [{ action: 'click', id: 'q' }], expect: { path: '/api/search', id: 'result', text: 'x' }, readOnlySearchForm: 'yes' } })
  assert.equal(bad.code, 1)
  assert.equal(bad.report, undefined)

  assert.ok(!requests.some(r => r.startsWith('POST') || r.includes('/submit')), 'no form was ever submitted: ' + requests.filter(r => r.includes('/submit')))
  console.log('Read-only search form contract passed', out)
} finally { server.close() }
