import { spawnSync } from 'node:child_process'
import { mkdir, readFile, readdir, access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { createBridge } from './dashboard/server/bridge.mjs'
import { startDemo } from './demo-app/dist/server.mjs'

const env = process.env
function dataDirectory() {
  const base = process.platform === 'win32'
    ? env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : env.XDG_DATA_HOME || join(homedir(), '.local', 'share')
  return resolve(env.OUTOFORDER_HOME || join(base, 'outoforder'))
}

async function loadFrontend() {
  const root = fileURLToPath(new URL('./dashboard/dist/', import.meta.url))
  const index = await readFile(join(root, 'index.html'))
  const files = new Map([['/', ['text/html', index]], ['/index.html', ['text/html', index]]])
  for (const file of await readdir(join(root, 'assets'))) {
    if (!/^[\w.-]+\.(js|css)$/.test(file)) continue
    files.set('/assets/' + file, [file.endsWith('.js') ? 'text/javascript' : 'text/css',
      await readFile(join(root, 'assets', file))])
  }
  for (const [, path] of index.toString().matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
    if (!files.has(path)) throw new Error('Missing dashboard asset ' + path)
  }
  return (path, res) => {
    if (path === '/healthz') return res.end('ready')
    const entry = files.get(path)
    if (!entry) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': entry[0], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' })
    res.end(entry[1])
  }
}

export async function start(command) {
  if (command === 'setup') {
    const cli = fileURLToPath(new URL('cli.js', import.meta.resolve('playwright/package.json')))
    const result = spawnSync(process.execPath, [cli, 'install', 'chromium', '--only-shell'], { stdio: 'inherit' })
    if (result.status !== 0) throw new Error('Chromium installation failed. Check connectivity and Playwright cache permissions.')
  }
  try {
    const browser = await chromium.launch()
    await browser.close()
  } catch {
    throw new Error('Cannot launch Chromium. Run outoforder setup and check PLAYWRIGHT_BROWSERS_PATH. Linux users need Playwright Chromium system dependencies (see docs/distribution.md).')
  }
  if (command === 'setup') return console.log('Chromium ready')
  const cwd = dataDirectory()
  const outputRoot = join(cwd, 'runs')
  await mkdir(outputRoot, { recursive: true, mode: 0o700 })
  await access(outputRoot, constants.W_OK)
  const port = 5174
  const origin = 'http://127.0.0.1:' + port
  const bridge = createBridge({ port, host: env.OUTOFORDER_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1',
    frontend: await loadFrontend(), cwd, outputRoot })
  let demo
  let stopping
  function stop() {
    return stopping ??= Promise.all([bridge.close(), demo?.close()])
  }
  let service = 'Paper & Grain (127.0.0.1:5173)'
  try {
    if (command === 'demo') {
      demo = await startDemo({ fixed: env.FIXED === '1', enableReset: env.DEMO_RESET === '1',
        token: env.OUTOFORDER_TOKEN, searchDelay: env.SEARCH_DELAY })
      if (!(await fetch(demo.origin + '/healthz')).ok) throw new Error('Demo readiness failed')
    }
    service = 'Dashboard (127.0.0.1:5174)'
    await bridge.listen()
    if (!(await fetch(origin + '/healthz')).ok) throw new Error('Dashboard readiness failed')
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
    console.log('Dashboard ready at', origin, 'Reports in', outputRoot)
    if (demo) console.log('Demo scan target', demo.origin + '/orders')
    return { stop }
  } catch (err) {
    await stop()
    if (err.code === 'EADDRINUSE') throw new Error(service + ' port already in use. Stop the conflicting service.')
    throw err
  }
}
