// Run from repository root after dashboard build.
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { basename, resolve } from 'node:path'
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'

const out=resolve('runs','cli-test-'+Date.now())
mkdirSync(out,{recursive:true})
const requests=[]
const server=createServer((req,res)=>{
  requests.push(req.method+' '+req.url)
  res.setHeader('Content-Type','text/html')
  if(req.url==='/done') return res.end('ok')
  const buttons={
    stuck:'<button id="go" onclick="result.textContent=\'Loading…\';fetch(\'/done\').then(()=>result.textContent=\'READY\').catch(()=>{})">Show</button>',
    recovered:'<button id="go" onclick="result.textContent=\'Loading…\';fetch(\'/done\').then(()=>result.textContent=\'READY\').catch(()=>result.textContent=\'Retry\')">Show</button>',
    good:'<button id="go" onclick="fetch(\'/done\').then(()=>result.textContent=\'READY\')">Show</button>',
    noise:'<button id="go" onclick="fetch(\'/done\')">Show</button>',
    blocked:'<button id="go" onclick="fetch(\'/write\',{method:\'POST\'})">Show</button>',
    unsafe:'<button id="go" onclick="fetch(\'/unsafe-click\')">Delete</button>',
    duplicate:'<button id="go">One</button><button id="go">Two</button>'
  }
  const extra=req.url==='/stuck'?'<button id="unnamed"></button>':''
  res.end('<!doctype html><html lang="en"><title>Fixture</title><output role="status" id="result"></output>'+buttons[req.url.slice(1)]+extra+'</html>')
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const file=resolve(out,'fixture.json')
writeFileSync(file,JSON.stringify({steps:[{action:'click',id:'go'}],expect:{path:'/done',id:'result',text:'READY'}}))
let browser,ui
try {
  ui=await preview({root:resolve('dashboard'),preview:{host:'127.0.0.1',port:0}})
  browser=await chromium.launch()
  async function checkImport(dir,pattern,audit){
    const page=await browser.newPage()
    await page.goto('http://127.0.0.1:'+ui.httpServer.address().port)
    await page.locator('input[type=file]').setInputFiles(['detection-report.json','scope.json'].map(n=>resolve(dir,n)))
    await page.getByText(pattern).first().waitFor({timeout:5000})
    if(audit){
      const panel=page.getByRole('region',{name:'Accessibility'})
      await panel.getByText(/axe-core/).waitFor({timeout:5000})
      if(audit.violations.length){
        await panel.getByText(/button-name/).click()
        await panel.getByText('#unnamed').waitFor({timeout:5000})
      }else assert.match(await panel.innerText(),/0 rules with violations/)
    }
    await page.screenshot({path:resolve(out,dir.split(/[\\/]/).pop()+'.png')})
    await page.close()
  }
  for(const name of ['denied','good','noise','blocked','unsafe','duplicate','stuck','recovered']){
    const evaluate=['stuck','recovered'].includes(name)
    const child=spawn(process.execPath,['--import','tsx','src/engine/cli.ts','guided',
      'http://127.0.0.1:'+server.address().port+'/'+name,'--workflow',file,
      ...(evaluate?['--evaluate','--axe']:[]),
      ...(name==='stuck'?['--trace']:[]),
      ...(name==='denied'?[]:['--authorized-local-qa'])],{stdio:['ignore','pipe','inherit']})
    let output=''
    child.stdout.on('data',chunk=>output+=chunk)
    const [code]=await once(child,'exit')
    assert.equal(code,evaluate||name==='good'?0:name==='denied'?1:2)
    if(name==='denied') {assert.equal(requests.length,0);continue}
    const dir=output.split(' {')[0].trim()
    const data=JSON.parse(readFileSync(resolve(dir,'detection-report.json')))
    const trace=resolve('.outoforder','traces',basename(dir)+'.zip')
    assert.equal(existsSync(trace),name==='stuck')
    if(name==='stuck')assert.equal(readFileSync(trace).readUInt32LE(),0x04034b50)
    assert.doesNotMatch(JSON.stringify(data),/\.zip|\.outoforder/)
    console.log(name,dir,data.workflow.reason)
    if(evaluate){
      assert.equal(data.workflow.reliability.status,'evaluated')
      assert.equal(data.workflow.observed,3)
      assert.equal(data.workflow.reliability.trials[0].applied,true)
      assert.equal(data.findings.length,name==='stuck'?1:0)
      if(name==='stuck')assert.equal(data.findings[0].reproductions.passed,3)
      assert.equal(data.accessibility.status,'completed')
      assert.deepEqual(data.accessibility.violations.map(v=>v.id),name==='stuck'?['button-name']:[])
      await checkImport(dir,/GET abort · evaluated/,data.accessibility)
      continue
    }
    assert.equal(data.workflow.reason,name==='good'?'observed':name==='noise'?'outcome-not-observed':'replay-failed')
    await checkImport(dir,name==='good'?/Evaluation completed/:/Evaluation inconclusive/)
  }
  assert(!requests.some(x=>x.startsWith('POST')||x.endsWith('/unsafe-click')))
  console.log('Guided CLI and imports passed')
}finally{await browser?.close();await ui?.close();server.close()}
