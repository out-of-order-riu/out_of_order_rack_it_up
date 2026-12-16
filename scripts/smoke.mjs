// Copy into an isolated npm installation or run against the published container port.
import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { resolve } from 'node:path'
import { get as httpGet } from 'node:http'
import { createRequire } from 'node:module'

const origin = 'http://127.0.0.1:5174'
const target = 'http://127.0.0.1:5173/orders'
const get = path => fetch(origin + path)
const post = (path, body, site = origin) => fetch(origin + path, {
  method: 'POST', headers: { origin: site, 'content-type': 'application/json' }, body: JSON.stringify(body)
})

async function check(demo) {
  const badHost = await new Promise((resolve, reject) => {
    httpGet(origin, { headers: { Host: 'invalid.example:5174' } }, response => {
      response.resume()
      resolve(response.statusCode)
    }).on('error', reject)
  })
  assert.equal(badHost, 403)
  const html = await (await get('/')).text()
  assert.match(html, /OutOfOrder/)
  for (const [, path] of html.matchAll(/"(\/assets\/[^"]+)"/g)) assert.equal((await get(path)).status, 200)
  assert.equal((await get('/package.json')).status, 404)
  assert.equal((await post('/api/scans', {}, 'https://invalid.example')).status, 403)
  assert.equal((await post('/api/scans', { target })).status, 400)
  for (const path of ['/api/ai/analyze', '/api/adaption/coverage']) assert.equal((await post(path, {})).status, 503)
  if (!demo) return
  const { chromium } = createRequire(resolve('package.json'))('playwright')
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    await page.locator('#root button').first().waitFor({ state: 'attached', timeout: 10000 })
    await page.locator('details > summary').filter({ hasText: 'Explore recorded examples' }).click()
    await page.locator('a[href="#report/search"]').click()
    await page.locator('.ooo-show img').nth(1).waitFor({ timeout: 5000 })
    await page.locator('.ooo-show a[href="#overview"]').click()
    await page.locator('a[href="#v2/calibration"]').click()
    await page.locator('.ooo-show a[href="#v2/calibration/search-buggy"]').waitFor({ timeout: 5000 })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
  const path = '/api/guided-runs'
  const response = await post(path, { target, preset: 'orders-baseline', authorized: true })
  const job = await response.json()
  assert.equal(response.status, 202, JSON.stringify(job))
  const url = path + '/' + job.id
  for (let i = 0; i < 120; i++) {
    await wait(500)
    const status = await (await get(url)).json()
    assert.notEqual(status.state, 'failed', JSON.stringify(status))
    if (status.state === 'completed') {
      assert.equal((await get(url + '/report')).status, 200)
      return
    }
  }
  assert.fail('Guided run timed out')
}

if (process.argv.includes('--container')) {
  await check(true)
} else {
  await import('./node_modules/outoforder/dashboard/server/v2.mjs')
  const cli = resolve('node_modules/outoforder/dist/engine/cli.js')
  process.env.OUTOFORDER_HOME = resolve('private reports')
  for (const key of ['GROQ_API_KEY', 'ADAPTION_API_KEY', 'OUTOFORDER_STORAGE_STATE']) delete process.env[key]
  for (const mode of ['dashboard', 'demo']) {
    await assert.rejects(get('/healthz'))
    const child = spawn(process.execPath, [cli, mode], { stdio: 'inherit' })
    const exited = once(child, 'exit')
    try {
      for (let i = 0; i < 100; i++) {
        assert.equal(child.exitCode, null)
        if (await get('/healthz').then(r => r.ok, () => false)) break
        await wait(100)
      }
      assert.throws(() => execFileSync(process.execPath, [cli, mode], { stdio: 'pipe' }), /port already in use/)
      await check(mode === 'demo')
    } finally {
      child.kill('SIGTERM')
      const [code] = await exited
      if (process.platform !== 'win32') assert.equal(code, 0)
    }
    await assert.rejects(get('/healthz'))
  }
  assert.ok((await readdir('private reports/runs')).some(name => name.startsWith('guided-')))
}
console.log('Distribution smoke passed')
