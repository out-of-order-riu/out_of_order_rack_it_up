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
