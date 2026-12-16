// Independent ground-truth harness for the Mealie stale-search pair (protocol docs/v2/protocol.md §9).
// Deliberately imports NO OutOfOrder code: plain Playwright only. It must agree with the product
// without sharing its logic. Reads only; the seeded recipes are never modified.
//
// usage: node harness/v2-ground-truth/mealie-search.mjs <port> <forward|reverse> [trials=3]
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const [port, schedule, trialsArg = '3'] = process.argv.slice(2);
if (!/^\d{2,5}$/.test(port ?? '') || !['forward', 'reverse'].includes(schedule)) {
  console.error('usage: mealie-search.mjs <port> <forward|reverse> [trials]');
  process.exit(2);
}
const base = `http://127.0.0.1:${port}`; // loopback only, by construction
const EARLIER = 'apple', LATER = 'banana';
const EXPECT_LATER = 'Banana Bread', STALE_EARLIER = 'Apple Pie';
const GAP_MS = 300, SETTLE_MS = 1500, WAIT_MS = 10_000;

const version = (await (await fetch(`${base}/api/app/about`)).json()).version;

function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

async function trial(browser, n) {
  const t0 = Date.now();
  const log = [];
  const mark = what => log.push({ what, ms: Date.now() - t0 });
  const ctx = await browser.newContext();
  try {
    const login = await ctx.request.post(`${base}/api/auth/token`, { form: { username: 'changeme@example.com', password: 'MyPassword' } });
    if (login.status() !== 200) return { n, valid: false, reason: `login ${login.status()}` };
    const page = await ctx.newPage();
    const held = { [EARLIER]: [], [LATER]: [] };
    const gate = { [EARLIER]: deferred(), [LATER]: deferred() };
    const arrived = { [EARLIER]: deferred(), [LATER]: deferred() };
    const delivered = { [EARLIER]: deferred(), [LATER]: deferred() };

    await page.route(u => u.pathname === '/api/recipes' && [EARLIER, LATER].includes(u.searchParams.get('search')), async route => {
      const q = new URL(route.request().url()).searchParams.get('search');
      held[q].push(route);
      mark(`request ${q}`);
      const response = await route.fetch(); // the server answers now; only delivery to the page is held
      arrived[q].resolve();
      await gate[q].promise;
      mark(`release ${q}`);
      await route.fulfill({ response });
    });
    page.on('requestfinished', r => {
      const u = new URL(r.url());
      const q = u.pathname === '/api/recipes' ? u.searchParams.get('search') : null;
      if (q === EARLIER || q === LATER) { mark(`delivered ${q}`); delivered[q].resolve(); }
    });

    const within = (p, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`timeout: ${what}`)), WAIT_MS))]);
    await page.goto(`${base}/user/profile`);
    await page.click('#input-v-0-4');
    await page.waitForSelector('#arrow-search', { state: 'visible' });
    await page.fill('#arrow-search', EARLIER);
    await within(arrived[EARLIER].promise, 'earlier request');
    await page.fill('#arrow-search', LATER);
    await within(arrived[LATER].promise, 'later request'); // overlap: the later read exists while the earlier is held

    const titles = page.locator('[role=dialog] .v-list-item-title:visible');
    if (schedule === 'forward') {
      gate[EARLIER].resolve();
      await within(delivered[EARLIER].promise, 'earlier delivery');
      await page.waitForTimeout(GAP_MS);
      gate[LATER].resolve();
    } else {
      gate[LATER].resolve();
      await within(delivered[LATER].promise, 'later delivery');
      // Render signal: the later result must be on screen before the earlier reply is released.
      await titles.filter({ hasText: EXPECT_LATER }).first().waitFor({ timeout: WAIT_MS });
      mark('later rendered');
      gate[EARLIER].resolve();
    }
    await within(Promise.all([delivered[EARLIER].promise, delivered[LATER].promise]), 'both deliveries');
    await page.waitForTimeout(SETTLE_MS);

    const input = await page.inputValue('#arrow-search');
    const shown = await titles.allInnerTexts();
    const order = log.filter(e => e.what.startsWith('delivered')).map(e => e.what.split(' ')[1]);
    const expectedOrder = schedule === 'forward' ? [EARLIER, LATER] : [LATER, EARLIER];
    const unique = held[EARLIER].length === 1 && held[LATER].length === 1;
    const applied = JSON.stringify(order) === JSON.stringify(expectedOrder);
    if (!unique || !applied || input !== LATER) {
      return { n, valid: false, reason: !unique ? 'ambiguous requests' : !applied ? `delivery order ${order}` : `input ${input}`, log };
    }
    const stale = shown.includes(STALE_EARLIER);
    const correct = shown.includes(EXPECT_LATER) && !stale;
    return { n, valid: true, outcome: stale ? 'stale' : correct ? 'correct' : 'other', shown, log };
  } catch (error) {
    return { n, valid: false, reason: String(error.message ?? error).split('\n')[0], log };
  } finally {
    await ctx.close();
  }
}

const browser = await chromium.launch();
const trials = [];
for (let n = 1; n <= Number(trialsArg); n++) trials.push(await trial(browser, n));
await browser.close();

const summary = {
  harness: 'mealie-search', version, schedule, port: Number(port), when: new Date().toISOString(),
  valid: trials.filter(t => t.valid).length, stale: trials.filter(t => t.outcome === 'stale').length,
  correct: trials.filter(t => t.outcome === 'correct').length, trials,
};
await mkdir('runs/v2-harness', { recursive: true });
const file = `runs/v2-harness/mealie-${version}-${schedule}-${Date.now()}.json`;
await writeFile(file, JSON.stringify(summary, null, 2));
console.log(`${version} ${schedule}: valid ${summary.valid}/${trials.length}, stale ${summary.stale}, correct ${summary.correct} -> ${file}`);
for (const t of trials) if (!t.valid) console.log(`  trial ${t.n} invalid: ${t.reason}`);
