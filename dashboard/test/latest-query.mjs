// Run from the feature checkout. Only the real product CLI produces the reports.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {resolve} from 'node:path'

const root=resolve('runs','pair-test-'+Date.now())
mkdirSync(root,{recursive:true})
const spec={steps:[{action:'input',id:'q',value:'red'},{action:'input',id:'q',value:'blue'}],
  previousText:'Ruby',expect:{path:'/items',id:'answer',text:'Ocean'}}
const file=resolve(root,'pair.json')
writeFileSync(file,JSON.stringify(spec))
const server=createServer((req,res)=>{
  const url=new URL(req.url,'http://127.0.0.1')
  if(url.pathname==='/items')return res.end(url.searchParams.get('term')==='red'?'Ruby':'Ocean')
  res.setHeader('Content-Type','text/html')
  res.end(`<input id=q><output id=answer></output><script>
    q.oninput=async()=>{
      const v=q.value
      if(location.pathname==='/missing' && v==='red')return
      const r=await fetch('/items?term='+v+'&seed='+Date.now())
      const t=await r.text()
      if(location.pathname==='/buggy'||v===q.value)answer.textContent=t
    }
  </script>`)
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
try{
  for(const name of ['buggy','fixed','missing','unstable']){
    const url='http://127.0.0.1:'+server.address().port+'/'+name
    const recording=resolve(root,'flow.json')
    const assertions=resolve(root,'expected.json')
    writeFileSync(recording,JSON.stringify({title:'Search',steps:[{type:'navigate',url},
      ...['red','blue'].map(value=>({type:'change',target:'main',selectors:[['#q']],value}))]}))
    writeFileSync(assertions,JSON.stringify({previousText:spec.previousText,expect:spec.expect}))
    const child=spawn(process.execPath,['--import','tsx','src/engine/cli.ts','guided',
      url,...(name==='buggy'||name==='fixed'?['--recording',recording,'--workflow',assertions]:['--workflow',file]),'--authorized-local-qa',
      '--evaluate','--latest-query','term',...(name==='unstable'?[]:['--repeatable-date'])],{stdio:['ignore','pipe','inherit']})
    let output=''
    child.stdout.on('data',b=>output+=b)
    const [code]=await once(child,'close')
    const dir=output.split(' {')[0].trim()
    const report=JSON.parse(readFileSync(resolve(dir,'detection-report.json')))
    const evaluated=name==='buggy'||name==='fixed'
    console.log(name,dir,code,report.workflow.reliability.status,report.findings.length)
    assert.equal(code,evaluated?0:2)
    assert.equal(report.workflow.reliability.status,evaluated?'evaluated':'inconclusive')
    assert.equal(report.findings.length,name==='buggy'?1:0)
    if(name==='buggy')assert.equal(report.findings[0].reproductions.passed,3)
    if(!evaluated)assert.equal(report.workflow.reliability.trials.length,0)
  }
}finally{server.close()}
