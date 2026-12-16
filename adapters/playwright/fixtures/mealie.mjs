// Fixture lifecycle for the Mealie cases: a fresh, disposable, loopback-only container per attempt.
// usage: node fixtures/mealie.mjs <reset|ready|cleanup> <port> <version>
//   reset    remove any old container, start a new one, wait for it, seed three synthetic recipes
//   ready    check the version and the seed; print the fixture revision as the last line
//   cleanup  remove the container
import { spawnSync } from 'node:child_process';

const [step, port, version] = process.argv.slice(2);
if (!['reset', 'ready', 'cleanup'].includes(step) || !/^\d{4,5}$/.test(port ?? '') || !/^v\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('usage: mealie.mjs <reset|ready|cleanup> <port> <vX.Y.Z>');
  process.exit(2);
}
const name = `ooo-v2-mealie-${port}`;
const base = `http://127.0.0.1:${port}`; // loopback only, by construction
const RECIPES = ['Apple Pie', 'Banana Bread', 'Cherry Tart'];
const docker = (...args) => spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function token() {
  const r = await fetch(`${base}/api/auth/token`, { method: 'POST', body: new URLSearchParams({ username: 'changeme@example.com', password: 'MyPassword' }) });
  if (!r.ok) throw new Error(`login ${r.status}`);
  return (await r.json()).access_token;
}

async function about() {
  try {
    const r = await fetch(`${base}/api/app/about`);
    return r.ok ? (await r.json()).version : null;
  } catch { return null; }
}

if (step === 'cleanup') {
  docker('rm', '-f', name);
  process.exit(0);
}

if (step === 'reset') {
  docker('rm', '-f', name);
  // Docker can take a moment to free the port and name after `rm -f`; retry briefly.
  let run;
  for (let i = 0; i < 10; i++) {
    run = docker('run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:9000`, '-e', 'ALLOW_SIGNUP=false', '-e', 'TZ=UTC', `ghcr.io/mealie-recipes/mealie:${version}`);
    if (run.status === 0) break;
    docker('rm', '-f', name);
    await sleep(1000);
  }
  if (run.status !== 0) { console.error(run.stderr.trim()); process.exit(1); }
  const until = Date.now() + 120_000;
  while ((await about()) === null) {
    if (Date.now() > until) { console.error('mealie did not answer within 120 s'); process.exit(1); }
    await sleep(500);
  }
  const auth = { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' };
  for (const recipe of RECIPES) {
    const r = await fetch(`${base}/api/recipes`, { method: 'POST', headers: auth, body: JSON.stringify({ name: recipe }) });
    if (!r.ok) { console.error(`seeding ${recipe}: ${r.status}`); process.exit(1); }
  }
  process.exit(0);
}

// ready
const seen = await about();
if (seen !== version) { console.error(`expected ${version}, found ${seen}`); process.exit(1); }
const list = await (await fetch(`${base}/api/recipes?perPage=50`, { headers: { Authorization: `Bearer ${await token()}` } })).json();
const names = (list.items ?? []).map(i => i.name).sort();
if (JSON.stringify(names) !== JSON.stringify(RECIPES)) { console.error(`unexpected seed: ${names.join(', ')}`); process.exit(1); }
console.log(`mealie-${version}-seed-1`);
