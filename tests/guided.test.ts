import { expect, test } from 'vitest';
import { parseGuided, guidedEvidence } from '../src/engine/guided.js';
import type { RequestEvent } from '../src/contracts.js';

const url = 'http://127.0.0.1:8080/fixture';
const step = {action:'click',id:'show'};
const fixture = {steps:[step],expect:{path:'/done',id:'result',text:'READY'}};
const raw = JSON.stringify(fixture);

test('guided files are bounded, local and declarative', () => {
  for (const target of ['https://example.org/', 'http://127.0.0.1:8080@other/',url+'?q=1',url+'/../'])
    expect(() => parseGuided(target,raw)).toThrow();
  for (const steps of [[],Array(9).fill(step),[{...step,script:'x'}],[{...step,id:'delete'}],
    [{...step,id:'a,b'}],[{...step,action:'goto'}],[{action:'input',id:'q',value:'x'.repeat(101)}]])
    expect(() => parseGuided(url,JSON.stringify({...fixture,steps}))).toThrow();
  expect(() => parseGuided(url,raw.replace('/done','//other'))).toThrow();
  expect(() => parseGuided(url,raw+' '.repeat(8192))).toThrow();
});

test('neither incidental traffic nor unchanged UI establishes the outcome', () => {
  const plan = parseGuided(url,raw);
  const event = {sentAt:0,deliveredAt:1,index:1,url:new URL('/done',url).href,method:'GET',completed:true,stepIndex:0,status:200};
  const run = (requestTimeline:RequestEvent[],changed=true) => guidedEvidence({
    screenshotPath:'',execution:{perturbationApplied:true,status:'ok', replayCompleted:true,diagnostics:{changed,targetStart:1}},requestTimeline,
  },plan).reason;
  expect(run([event])).toBe('observed');
  expect(run([event],false)).toBe('outcome-not-observed');
  for (const events of [[],[event,event],[{...event,index:0}],[{...event,status:500}],
    [{...event,stepIndex:1}],[{...event,url:new URL('/heartbeat',url).href}]])
    expect(run(events)).toBe('request-missing-or-ambiguous');
});

import { recordedPlan } from '../src/engine/recorder.js';

const navigate = {type:'navigate',url,assertedEvents:[{type:'navigation',url,title:'Orders'}]};
const click = {type:'click',selectors:[['aria/Show'],['#show']],offsetX:10,offsetY:20,target:'main'};
const recording = (...steps:unknown[]) => JSON.stringify({title:'QA',steps});
const assertion = JSON.stringify({expect:fixture.expect});

test('Recorder actions use the same guided contract with a separate assertion', () => {
  expect(recordedPlan(url, recording(navigate,click), assertion)).toEqual(parseGuided(url,raw));
  const input = {type:'change',selectors:[['#q']],value:'red'};
  const plan = recordedPlan(url,recording(navigate,input,{...input,value:'blue'}),
    JSON.stringify({expect:fixture.expect,previousText:'Ruby'}));
  expect(plan.journey.steps.map(s=>s.value)).toEqual(['red','blue']);
});

test('Recorder refuses alternate targets, scripts, unsafe selectors and embedded expectations', () => {
  for (const action of [{type:'waitForExpression',expression:'true'}, {...click,frame:[0]},
    {...click,selectors:[['#delete']]},{...click,selectors:[['#a'],['#b']]},
    {...click,selectors:[['#a','#b']]},{...click,button:'secondary'}, {...click,target:'popup'},
    {...click,script:'x'}, {...click,assertedEvents:[]},navigate]) {
    expect(()=>recordedPlan(url,recording(navigate,action),assertion)).toThrow();
  }
  for (const spec of ['{}',raw,'{"steps":[]}']) expect(()=>recordedPlan(url,recording(navigate,click),spec)).toThrow();
  expect(()=>recordedPlan(url,recording({...navigate,url:url+'/other'},click),assertion)).toThrow();
  expect(()=>recordedPlan(url,recording(click),assertion)).toThrow();
  const viewport = {type:'setViewport',width:1280,height:800,isMobile:false};
  expect(recordedPlan(url,recording(viewport,navigate,click),assertion)).toEqual(parseGuided(url,raw));
  expect(()=>recordedPlan(url,recording({...viewport,isMobile:0},navigate,click),assertion)).toThrow();
});

test('read-only search form declaration is opt-in, exactly true and carried on the outcome', () => {
  const input = {steps:[{action:'input',id:'q',value:'abc'}],expect:{path:'/done',id:'result',text:'READY'}};
  expect(parseGuided(url,JSON.stringify(input)).outcome.readOnlySearchForm).toBeUndefined();
  expect(parseGuided(url,JSON.stringify({...input,readOnlySearchForm:true})).outcome.readOnlySearchForm).toBe(true);
  for (const value of [false,'true',1,null])
    expect(() => parseGuided(url,JSON.stringify({...input,readOnlySearchForm:value}))).toThrow();
  expect(() => parseGuided(url,JSON.stringify({...input,formAction:'post'}))).toThrow();
});

test('the expected result can be found by its exact visible text, never by an unsafe string', () => {
  const input = {steps:[{action:'input',id:'q',value:'abc'}]};
  const byText = parseGuided(url,JSON.stringify({...input,expect:{path:'/done',text:'1-1 of 1'}}));
  expect(byText.outcome.selector).toBe('text="1-1 of 1" >> visible=true');
  // Existing id-based declarations are unchanged.
  expect(parseGuided(url,JSON.stringify({...input,expect:{path:'/done',id:'result',text:'READY'}})).outcome.selector).toBe('#result');
  for (const text of ['say "hi"','back\\slash'])
    expect(() => parseGuided(url,JSON.stringify({...input,expect:{path:'/done',text}}))).toThrow();
  expect(() => parseGuided(url,JSON.stringify({...input,expect:{path:'/done',text:'x',extra:1}}))).toThrow();
});

test('functional assertions require explicit scope, exact text and every declared result', () => {
  const visible = {visibleOnly:true,text:'Ready',alsoText:'Ocean'};
  const plan = parseGuided(url,JSON.stringify({steps:[],expect:visible}));
  const run = (additional:boolean) => guidedEvidence({screenshotPath:'',requestTimeline:[],
    execution:{status:'ok',replayCompleted:true,perturbationApplied:false,
      diagnostics:{matchedText:true,matchedAdditional:additional,changed:false}}},plan);
  expect(run(true).reason).toBe('observed');
  expect(run(false).reason).toBe('outcome-not-observed');
  for (const declaration of [{...visible,visibleOnly:false},{...visible,path:'/api'}, {text:'Ready'},
    {...visible,alsoText:'" >> css=*'}]) {
    expect(()=>parseGuided(url,JSON.stringify({steps:[],expect:declaration}))).toThrow();
  }
});

test('failureNotText is an opt-in negative expectation for GET-bound checks only', () => {
  const url = 'http://127.0.0.1:4533/app/';
  const base = { steps: [{ action: 'input', id: 'q', value: 'a' }] };
  const plan = parseGuided(url, JSON.stringify({ ...base, expect: { path: '/api/x', text: 'ok', failureNotText: 'No results' } }));
  expect(plan.outcome.failureNotText).toBe('No results');
  expect(() => parseGuided(url, JSON.stringify({ steps: [], expect: { visibleOnly: true, text: 'ok', failureNotText: 'x' } }))).toThrow();
  expect(parseGuided(url, JSON.stringify({ ...base, expect: { path: '/api/x', text: 'ok' } })).outcome.failureNotText).toBeUndefined();
});
