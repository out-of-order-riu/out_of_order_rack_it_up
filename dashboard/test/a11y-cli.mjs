// Run from repository root after the dashboard build: node dashboard/test/a11y-cli.mjs
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'

const out = resolve('runs', 'a11y-test-' + Date.now())
mkdirSync(out, { recursive: true })
const requests = []
const lang = '<!doctype html><html lang="en"><title>Fixture</title>'
const server = createServer((req, res) => {
  requests.push(req.method + ' ' + req.url)
  if (req.url === '/redirect') { res.writeHead(302,{location:'/good'}); return res.end() }
  if (req.url === '/missing') { res.statusCode = 404; return res.end('no') }
  if (req.url === '/text') { res.setHeader('Content-Type', 'text/plain'); return res.end('plain') }
  if (req.url === '/p.png') { res.setHeader('Content-Type', 'image/png'); return res.end(Buffer.alloc(0)) }
  res.setHeader('Content-Type', 'text/html')
  // Known violations: unnamed button and an image without alternative text. The POST must be blocked.
  if (req.url === '/bad') return res.end(lang + '<main><button id="unnamed"></button><img id="noalt" src="/p.png">' +
    '<script>fetch("/write",{method:"POST"}).catch(()=>{})</script></main></html>')
  // Content added by script after the load event must still be audited (client-rendered apps).
  if (req.url === '/late') return res.end(lang + '<main id="app"></main><script>setTimeout(()=>{app.innerHTML="<button id=\'late\'></button>"},600)</script></html>')
  // Page behind a login: only a request carrying the session cookie gets the page.
  if (req.url === '/private') {
    if (!/(^|;\s*)s=1/.test(req.headers.cookie ?? '')) { res.statusCode = 401; return res.end('login') }
    return res.end(lang + '<main><button id="private"></button></main></html>')
  }
  // Healthy control for the same six rules.
  if (req.url === '/good') return res.end(lang + '<main><button>Save</button><img alt="Logo" src="/p.png">' +
    '<label for="q">Search</label><input id="q"><a href="/good">Home</a></main></html>')
  res.end(lang + 'ok</html>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const base = 'http://127.0.0.1:' + server.address().port

async function cli(args) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/engine/cli.ts', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  child.stdout.on('data', c => stdout += c)
  child.stderr.on('data', () => {})
  const [code] = await once(child, 'exit')
  const dir = stdout.split(/\s+\{/)[0].trim().split('\n').at(-1)
  return { code, stdout, report: () => JSON.parse(readFileSync(resolve(dir, 'detection-report.json'), 'utf8')), dir }
}

let browser, ui
try {
  const redirected = await cli(['a11y', base + '/redirect', '--authorized-local-qa', '--out', out])
  assert.equal(redirected.report().accessibility.reason, 'page-redirected')
  assert.equal(redirected.report().modules.accessibility.status, 'inconclusive')
  // 1 + 2: known violation detected, healthy control clean.
  const bad = await cli(['a11y', base + '/bad', '--authorized-local-qa', '--out', out])
  assert.equal(bad.code, 0)
  const badReport = bad.report()
  assert.deepEqual(badReport.accessibility.violations.map(v => v.id).sort(), ['button-name', 'image-alt'])
  assert.ok(badReport.accessibility.violations.every(v => v.count === 1 && v.impact && v.targets.length === 1))
  assert.equal(badReport.accessibility.scope, 'page-load')
  assert.ok(!badReport.accessibility.passed.includes('button-name'), 'a rule with a violation is not passed')
  assert.equal(badReport.accessibility.version, JSON.parse(readFileSync('node_modules/axe-core/package.json', 'utf8')).version)
  assert.deepEqual(badReport.findings, [])
  assert.deepEqual(badReport.modules, { workflow: { status: 'not-requested' }, reliability: { status: 'not-requested' }, accessibility: { status: 'completed' } })
  assert.ok(!requests.some(r => r.startsWith('POST')), 'POST must be blocked')

  const good = await cli(['a11y', base + '/good', '--authorized-local-qa', '--out', out])
  assert.equal(good.code, 0)
  const goodReport = good.report()
  assert.deepEqual(goodReport.accessibility.violations, [])
  assert.equal(goodReport.accessibility.status, 'completed')
  assert.ok(goodReport.accessibility.passed.length >= 4)

  const late = await cli(['a11y', base + '/late', '--authorized-local-qa', '--out', out])
  assert.equal(late.code, 0)
  assert.deepEqual(late.report().accessibility.violations.map(v => v.id), ['button-name'])

  const session = resolve(out, 'session.json')
  writeFileSync(session, JSON.stringify({ cookies: [{ name: 's', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }], origins: [] }))
  const anonymous = await cli(['a11y', base + '/private', '--authorized-local-qa', '--out', out])
  assert.equal(anonymous.code, 2)
  assert.equal(anonymous.report().modules.accessibility.status, 'failed')
  const loggedIn = await cli(['a11y', base + '/private', '--authorized-local-qa', '--storage-state', session, '--out', out])
  assert.equal(loggedIn.code, 0)
  assert.deepEqual(loggedIn.report().accessibility.violations.map(v => v.id), ['button-name'])

  // Outcomes other than completed are explicit, not silent.
  const missing = await cli(['a11y', base + '/missing', '--authorized-local-qa', '--out', out])
  assert.equal(missing.code, 2)
  assert.equal(missing.report().modules.accessibility.status, 'failed')
  const text = await cli(['a11y', base + '/text', '--authorized-local-qa', '--out', out])
  assert.equal(text.code, 2)
  assert.equal(text.report().modules.accessibility.status, 'unsupported')

  // Authorization and scope refusals make no request.
  const before = requests.length
  assert.equal((await cli(['a11y', base + '/bad', '--out', out])).code, 1)
  assert.equal((await cli(['a11y', 'http://example.com/', '--authorized-local-qa', '--out', out])).code, 1)
  assert.equal(requests.length, before)

  // 3: a failed guided baseline does not block the independent audit.
  const workflow = resolve(out, 'broken.json')
  writeFileSync(workflow, JSON.stringify({ steps: [{ action: 'click', id: 'nope' }], expect: { path: '/done', id: 'result', text: 'READY' } }))
  const guided = await cli(['guided', base + '/bad', '--workflow', workflow, '--axe', '--authorized-local-qa'])
  assert.equal(guided.code, 2)
  const guidedReport = guided.report()
  assert.equal(guidedReport.workflow.evaluation, 'inconclusive')
  assert.equal(guidedReport.accessibility.status, 'completed')
  assert.equal(guidedReport.accessibility.scope, 'page-load')
  assert.deepEqual(guidedReport.accessibility.violations.map(v => v.id).sort(), ['button-name', 'image-alt'])
  assert.equal(guidedReport.modules.workflow.status, 'failed')
  assert.equal(guidedReport.modules.accessibility.status, 'completed')
  assert.equal(guidedReport.modules.reliability.status, 'not-requested')
  assert.ok(!requests.some(r => r.startsWith('POST')), 'POST must stay blocked')

  // 5: the dashboard shows the independent module outcomes and accessibility evidence.
  ui = await preview({ root: resolve('dashboard'), preview: { host: '127.0.0.1', port: 0 } })
  browser = await chromium.launch()
  for (const [run, workflowText, a11yText] of [[bad, /Not requested/, /Independent page load/], [guided, /Failed/, /Independent page load/]]) {
    const page = await browser.newPage()
    await page.goto('http://127.0.0.1:' + ui.httpServer.address().port)
    await page.locator('input[type=file]').setInputFiles(['detection-report.json', 'scope.json'].map(n => resolve(run.dir, n)))
    const modules = page.getByRole('region', { name: 'Module outcomes' })
    if (run === bad) {
      await modules.waitFor({ timeout: 5000 })
      const body = await page.locator('body').innerText()
      assert.match(body, /Accessibility check only/)
      assert.match(body, /Detector checks\s*·\s*Not requested/)
      assert.doesNotMatch(body, /older report|coverage was not recorded|Assistance not recorded/)
    }
    await modules.waitFor({ timeout: 5000 })
    assert.match(await modules.innerText(), workflowText)
    assert.match(await modules.innerText(), /Accessibility\s*·\s*Completed/)
    const panel = page.getByRole('region', { name: 'Accessibility' })
    assert.match(await panel.innerText(), a11yText)
    await panel.getByText(/button-name/).click()
    await panel.getByText('#unnamed').waitFor({ timeout: 5000 })
    assert.match(await panel.innerText(), /image-alt/)
    await page.screenshot({ path: resolve(out, run === bad ? 'a11y-only.png' : 'guided-failed-a11y.png') })
    await page.close()
  }
  console.log('Independent accessibility CLI, decoupling and dashboard import passed', out)
} finally { await browser?.close(); await ui?.close(); server.close() }
