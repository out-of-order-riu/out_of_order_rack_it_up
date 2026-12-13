// Run from dashboard after the engine and dashboard builds. No AI or saved session.
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { createBridge } from '../server/bridge.mjs';

const fixture = createServer((req,res)=>{
  res.setHeader('Content-Type','text/html');
  if (req.url.startsWith('/data')) return res.end(req.url === '/data?current' ? 'Sky' : 'Initial');
  if (req.url === '/two') return res.end(`<button id="show" onclick="load('current')">Show</button><p id="output"></p>
    <script>async function load(key){output.textContent=await fetch('/data?'+key).then(r=>r.text())}load('initial')</script>`);
  if (req.url === '/item') return res.end('<article><h1>Quartz</h1><p>Box 7</p></article>');
  res.end(`<main><a href="/item">Details</a>
    <input id="filter" oninput="document.querySelector('output').textContent=this.value==='xy'?'No matches':'Filtered'">
    <output>Ready</output></main>`);
});
fixture.listen(0,'127.0.0.1');
await once(fixture,'listening');
const base = 'http://127.0.0.1:'+fixture.address().port;
const bridge = createBridge({port:0});
await bridge.listen();
const endpoint = 'http://127.0.0.1:'+bridge.server.address().port;
const ui = await preview({preview:{host:'127.0.0.1',port:0,proxy:{'/api':{target:endpoint,changeOrigin:true}}}});
const url = 'http://127.0.0.1:'+ui.httpServer.address().port;
process.env.OUTOFORDER_DASHBOARD_ORIGINS = url;
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror',err=>console.error(err.message));
  await page.goto(url);
  await page.locator('#target').fill(base+'/');
  await page.getByRole('checkbox',{name:/authorized to scan/i}).check();
  await page.getByRole('button',{name:/Run Scan/}).click();
  const review = page.getByRole('region',{name:'Review discovered checks'});
  await review.waitFor();
  assert.match(await review.innerText(),/Functional candidates · 1/);
  const submit = review.getByRole('button',{name:'Evaluate reviewed check'});
  assert(await submit.isDisabled());
  const expected = review.locator('[name=expected]');
  assert.equal(await expected.inputValue(),'');
  await review.locator('[name=input]').fill('xy');
  const confirmation = review.getByRole('checkbox').first();
  await confirmation.check();
  await expected.fill('No matches');
  assert(!await confirmation.isChecked());
  await confirmation.check();
  await review.getByRole('checkbox').last().check();
  await submit.click();
  await page.getByText(/Functional checks verified · 1 of 1/).waitFor();
  assert.match(await page.locator('.report-meta').innerText(),/Reliability was not tested/);
  assert.match(await page.locator('.report-meta').innerText(),/Operator-reviewed expectation/);
  await page.getByText('Review another check from the previous discovery').click();
  assert.equal(await expected.inputValue(),'');
  assert(await submit.isDisabled());
  console.log('Live discovery, independent review, functional verification and report passed');

  async function check(target,review) {
    const response = await fetch(endpoint+'/api/guided-runs',{method:'POST',headers:{origin:endpoint,'content-type':'application/json'},
      body:JSON.stringify({target,authorized:true,preset:'reviewed',review:{form:false,evaluate:false,confirmed:true,...review}})});
    assert.equal(response.status,202);
    const job = bridge.jobs.get((await response.json()).id);
    while (['queued','running'].includes(job.state)) await new Promise(resolve=>setTimeout(resolve,200));
    assert.equal(job.state,'completed',job.error);
    const report = await fetch(endpoint+'/api/guided-runs/'+job.id+'/report');
    return (await report.json()).files[0].value;
  }
  const detail = {action:'page',id:'',expected:'Quartz',also:'Box 7'};
  assert.equal((await check(base+'/item',detail)).workflow.observed,3);
  assert.equal((await check(base+'/item',{...detail,also:'Box 4'})).workflow.observed,0);
  console.log('Direct detail assertions passed including incorrect secondary expectation');
  const abort = await check(base+'/two',{action:'click',id:'show',expected:'Sky',path:'/data',evaluate:true});
  assert.equal(abort.workflow.reliability.comparisons,1);
  assert.equal(abort.workflow.reliability.trials[0].applied,true);
  console.log('Initial GET and action GET on the same path correctly separated');
} finally {
  await browser?.close();
  await ui.close();
  await bridge.close();
  fixture.close();
}
