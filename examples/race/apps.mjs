// Disposable, loopback-only copies of the apps these tests run against, with synthetic data.
// usage: node apps.mjs up|down
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const docker = (...args) => {
  const r = spawnSync('docker', args, { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`docker ${args[0]}: ${r.stderr}`);
};
const mealie = fileURLToPath(new URL('../../adapters/playwright/fixtures/mealie.mjs', import.meta.url));
const MEALIE = [['19931', 'v3.31.0'], ['19933', 'v3.33.0']];
const APPS = {
  'ooo-race-homebox': ['19941:7745', 'ghcr.io/sysadminsmedia/homebox:0.27.1', { HBOX_OPTIONS_ALLOW_ANALYTICS: 'false', HBOX_AUTH_API_KEY_PEPPER: 'synthetic-local-pepper-0000000000000000' }],
  'ooo-race-vikunja': ['19942:3456', 'vikunja/vikunja:2.9.1', { VIKUNJA_SERVICE_PUBLICURL: 'http://127.0.0.1:19942/', VIKUNJA_DATABASE_PATH: '/tmp/v.db', VIKUNJA_FILES_BASEPATH: '/tmp/files', VIKUNJA_SERVICE_SECRET: 'synthetic-local-secret-000000000' }],
  'ooo-race-gitea': ['19943:3000', 'gitea/gitea:28.5.0', { GITEA__security__INSTALL_LOCK: 'true', GITEA__database__DB_TYPE: 'sqlite3', GITEA__server__ROOT_URL: 'http://127.0.0.1:19943/' }],
};
const password = 'Synthetic-1234';

async function call(url, method, body, headers = {}) {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
  return r.status === 204 ? null : r.json();
}
async function ready(url) {
  for (let i = 0; i < 60; i++) {
    if (await fetch(url).then(r => r.ok, () => false)) return;
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error(`${url} did not start`);
}

const seed = {
  async homebox() {
    const api = 'http://127.0.0.1:19941/api/v1';
    await ready(`${api}/status`);
    await fetch(`${api}/users/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'tester', email: 't@example.com', password, token: '' }) });
    const { token } = await call(`${api}/users/login`, 'POST', { username: 't@example.com', password });
    const auth = { authorization: token };
    const type = (await call(`${api}/entity-types`, 'GET', undefined, auth)).find(t => !t.isLocation);
    const places = await call(`${api}/entities?isLocation=true&filterChildren=false`, 'GET', undefined, auth);
    for (const name of ['Apple peeler', 'Banana slicer', 'Cherry pitter']) await call(`${api}/entities`, 'POST', { name, quantity: 1, entityTypeId: type.id, parentId: (places.items ?? places)[0].id, description: '' }, auth);
  },
  async vikunja() {
    const api = 'http://127.0.0.1:19942/api/v1';
    await ready(`${api}/info`);
    await call(`${api}/register`, 'POST', { username: 'tester', email: 't@example.com', password });
    const { token } = await call(`${api}/login`, 'POST', { username: 'tester', password });
    const auth = { authorization: `Bearer ${token}` };
    for (const [title, tasks] of [['Kitchen', ['Apple pie', 'Banana bread']], ['Garden', ['Mow lawn', 'Plant roses']]]) {
      const { id } = await call(`${api}/projects`, 'PUT', { title }, auth);
      for (const task of tasks) await call(`${api}/projects/${id}/tasks`, 'PUT', { title: task }, auth);
    }
  },
  async gitea() {
    await ready('http://127.0.0.1:19943/api/healthz');
    docker('exec', '-u', 'git', 'ooo-race-gitea', 'gitea', 'admin', 'user', 'create', '--username', 'tester', '--password', password, '--email', 't@example.com', '--admin', '--must-change-password=false');
    const auth = { authorization: `Basic ${btoa(`tester:${password}`)}` };
    for (const name of ['apple-pie', 'banana-bread']) await call('http://127.0.0.1:19943/api/v1/user/repos', 'POST', { name, auto_init: true }, auth);
  },
};

const step = process.argv[2];
if (step !== 'up' && step !== 'down') { console.error('usage: node apps.mjs up|down'); process.exit(2); }
for (const name of Object.keys(APPS)) spawnSync('docker', ['rm', '-f', name], { windowsHide: true });
for (const [port, version] of MEALIE) {
  const r = spawnSync(process.execPath, [mealie, step === 'up' ? 'reset' : 'cleanup', port, version], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
}
if (step === 'up') {
  for (const [name, [port, image, env]] of Object.entries(APPS)) docker('run', '-d', '--name', name, '-p', `127.0.0.1:${port}`, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), image);
  await Promise.all([seed.homebox(), seed.vikunja(), seed.gitea()]);
  console.log('ready');
}
