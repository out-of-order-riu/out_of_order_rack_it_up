// Run from the pinned checkout with node --import tsx. No target or script input.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const load = file => import(pathToFileURL(resolve('src',file+'.ts')).href)
const {parseGuided,guidedEvidence}=await load('engine/guided')
const {launch} = await load('engine/browser')
const {verifyTarget,createLimiter} = await load('engine/scope')
const {explore} = await load('engine/explorer')
const {createRunner} = await load('engine/runner')
const {generateJourneys} = await load('detect/journeys')
const open = '<button id="open" onclick="panel.showModal()">Open</button>'
const field = '<input id="entry" oninput="finish(this.value)">'
const menu = '<button id="more" onclick="choices.hidden=false">More</button>'
const choice = '<div role="menu" id="choices" hidden><button id="pick" onclick="finish()">Choose</button></div>'
const cases = {
  dialog: [open+'<dialog id="panel">'+field+'</dialog>', ['open','entry']],
  menu: [menu+choice, ['more','pick']],
  background: [menu+choice+'<script>setTimeout(()=>fetch("/heartbeat"),650)</script>', ['more','pick']],
  reveal: ['<button id="show" onclick="entry.hidden=false">Show</button>'+field.replace('<input','<input hidden'), ['show','entry']],
  focus: ['<input readonly id="launcher" onclick="entry.hidden=false; entry.focus()">'+field.replace('<input','<input hidden'), ['launcher','entry']],
  chain: [menu+'<div id="choices" hidden>'+open+'</div><dialog id="panel"><input id="entry" oninput="apply.disabled=false"><button id="apply" disabled onclick="finish(entry.value)">Apply</button></dialog>', ['more','open','entry','apply']],
  activate: ['<input id="entry" onclick="this.dataset.ready=1" oninput="if(this.dataset.ready)finish(this.value)">',['entry','entry']],
  direct: [field,['entry']]
}
const outDir = resolve('runs','workflow-'+Date.now())
mkdirSync(outDir,{recursive:true})
console.log(outDir)
const save = (name,value)=>writeFileSync(resolve(outDir,name+'.json'),JSON.stringify(value,null,2))
let hits=[]
const server=createServer((req,res)=>{
  hits.push([Date.now(),req.method,req.url])
  if(req.method!=='GET'){res.writeHead(405);return res.end()}
  if(req.url==='/done'||req.url==='/heartbeat')return res.end('ok')
  const name=req.url.slice(1)
  if(!Object.hasOwn(cases,name)){res.writeHead(404);return res.end()}
  res.setHeader('Content-Type','text/html')
  res.end('<!doctype html><output id="result"></output><script>async function finish(v="react"){if(v==="react" && (await fetch("/done")).ok) result.textContent="COMPLETE"}</script>'+cases[name][0])
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
let browser
const rows=[]
try{
  browser=await launch({headed:false})
  const limiter=createLimiter()
  for(const [name,[,ids]] of Object.entries(cases)){
    const pageUrl='http://127.0.0.1:'+server.address().port+'/'+name
    const scope=await verifyTarget(pageUrl,undefined)
    assert(scope.allowed && scope.origin===new URL(pageUrl).origin)
    const runner=createRunner({browser,origin:scope.origin,limiter,outDir,allowMutations:false,resetUrl:null})
    hits=[]
    const log=[]
    const found=await explore(browser,pageUrl,{allowMutations:false,allowDestructive:false,dependent:true,maxActions:12,maxDepth:1,log:m=>log.push(m)})
    const generated=generateJourneys(found.actions)
    const done=()=>hits.some(h=>h[2]==='/done')
    const row={name,discovery:done(),patterns:found.actions.map(a=>a.requestUrlPattern||'-'),generated:generated.length,auto:0}
    save(name+'-discovery',{scope,found,generated,hits,log})
    async function replay(mode,journey){
      hits=[]
      const result=await runner(journey,{kind:'none'})
      save(name+'-'+mode+'-'+journey.id,{mode,journey,result,hits})
      return done() && result.visibleText.includes('COMPLETE') && result.execution?.status==='ok' && result.execution.replayCompleted
    }
    for(const j of generated)if(await replay('automatic',j))row.auto++
    const steps=ids.map((id,i)=>id==='entry' && (name!=='activate'||i===1)?{action:'input',selector:'#entry',value:'react'}:{action:'click',selector:'#'+id})
    row.explicit=await replay('developer-supplied',{id:name,name,pageUrl,template:'failure',priority:1,steps})
    const spec={steps:steps.map(({selector,...rest})=>({...rest,id:selector.slice(1)})),expect:{path:'/done',id:'result',text:'COMPLETE'}}
    save(name+'-plan',spec)
    const plan=parseGuided(pageUrl,JSON.stringify(spec))
    const guided=createRunner({browser,origin:scope.origin,limiter,outDir,allowMutations:false,guidedOutcome:plan.outcome})
    row.guided=[]
    for(let i=0;i<3;i++){
      const result=await guided({...plan.journey,id:name+'-guided'},{kind:'none'})
      const evidence=guidedEvidence(result,plan)
      save(name+'-guided-'+i,{evidence,result})
      row.guided.push(evidence.reason)
    }
    if(name==='dialog'){
      const missing={...plan.journey,id:'missing',steps:plan.journey.steps.slice(1)}
      const result=await guided(missing,{kind:'none'})
      save('missing',result)
      assert.equal(result.execution.status,'replay-failed')
      assert.equal(result.execution.diagnostics.step,1)
    }
    rows.push(row);save('summary',rows);console.log(JSON.stringify(row))
  }
  for(const r of rows.filter(r=>r.name!=='direct')){
    assert.equal(r.auto,r.name==='activate'?2:1,r.name)
    assert.equal(r.discovery,true,r.name)
  }
  assert(rows.find(r=>r.name==='activate').generated>0)
  assert(rows.find(r=>r.name==='background').patterns.includes('/heartbeat'))
  assert(rows.every(r=>r.explicit && r.guided.every(x=>x==='observed')))
  assert.equal(rows.find(r=>r.name==='direct').auto,2)
}finally{await browser?.close();server.close()}
