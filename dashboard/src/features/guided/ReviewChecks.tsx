import { useState } from 'react';
import type { Proposal } from '../report/proposals';
import type { Report } from '../report/report';

export type Review = Pick<Proposal,'action'|'id'|'form'|'path'> & {
  input?: string;
  expected: string;
  also?: string;
  evaluate: boolean;
  confirmed: boolean;
};
type Props = { busy:boolean; run:(target:string,review:Review)=>void };

export function ReviewChecks({ review, ...props }: Props & {review:NonNullable<Report['exploration']>['review']}) {
  const [index,setIndex] = useState(0);
  const option = review.options[index];
  return <section className="panel scan review" aria-label="Review discovered checks">
    <h2>Review discovered checks</h2>
    <p>Functional candidates · {review.candidates ?? 'unknown (missing eligible page evidence)'} · Single GET candidates · {review.getCandidates ?? 'unknown'}
      {' · '}{review.navigation} links · {review.views} eligible source pages · {review.duplicates} duplicates</p>
    <p>Observations only. No expectations reviewed or assertions verified during discovery.</p>
    {!!review.manual.length && <details><summary>Manual QA · unsupported or ambiguous probes</summary>
      <ul>{review.manual.map(([reason,n])=><li key={reason}>{reason} · {n}</li>)}</ul></details>}
    {!review.candidates && <p>No supported result transition or single GET established. A source page can still be checked against known fixture text.</p>}
    {option ? <>
      <label htmlFor="proposal">Choose a check · up to 12 controls and 12 pages</label>
      <select disabled={props.busy} id="proposal" value={index} onChange={e=>setIndex(Number(e.target.value))}>
        {review.options.map((item,i)=><option key={i} value={i}>
          {item.action === 'page' ? 'Page text' : item.action+' #'+item.id} · {item.target}
        </option>)}
      </select>
      <Check key={index} item={option} {...props}/>
    </> : <p>Manual QA only. Rescan an authorized simple HTTP page on 127.0.0.1 with a port.</p>}
  </section>;
}

function Check({item,busy,run}: Props & {item:Proposal}) {
  const [confirmed,confirm] = useState(false);
  const [authorized,authorize] = useState(false);
  const [mode,setMode] = useState(item.path ? 'get' : 'visible');
  const {target,action,id,form,path} = item;
  const clear = () => { confirm(false); authorize(false); };
  return <form onSubmit={event=>{
    event.preventDefault();
    if (busy || !confirmed || !authorized) return;
    const fields = new FormData(event.currentTarget);
    run(target,{action,id,form,confirmed,expected:String(fields.get('expected')),also:String(fields.get('also')) || undefined,
      input:action === 'input' ? String(fields.get('input')) : undefined,
      path:mode === 'visible' ? undefined : path,evaluate:mode === 'abort'});
    clear();
  }}>
    <p><strong>{target}</strong> · {item.source}</p>
    <p>{action === 'page' ? 'Direct page load only. No link or navigation behavior is asserted.'
      : <>{action} #{id} · {item.changed ? 'Page text changed' : 'No text change recorded'} · {path ? 'GET '+path : 'No unique supported GET. Reliability unavailable.'}</>}</p>
    <p>Use synthetic data and an independent source of truth. Adaption suggestions require independent verification. This run starts without a saved session.</p>
    <fieldset disabled={busy} onChange={clear}>
      {action === 'input' && <label>Synthetic input<input name="input" type="text" required maxLength={100}/></label>}
      <label>Expected unique visible text{action !== 'page' && ' after the action (must be new)'}
        <input name="expected" type="text" required maxLength={100}/></label>
      <label>Additional unique visible text (optional)<input name="also" type="text" maxLength={100}/></label>
      {path && <label>Evaluation<select value={mode} onChange={event=>setMode(event.target.value)}>
        <option value="get">Functional · require GET and changed text</option>
        <option value="abort">Functional + reliability · abort the GET after three successful controls</option>
        <option value="visible">Functional · changed text only, no GET assertion</option>
      </select></label>}
    </fieldset>
    <label className="acknowledge"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>confirm(e.target.checked)}/>
      I independently verified the intended behavior, input and expected text. {form && 'This is a read-only same-origin GET search form. '}This check is read-only.</label>
    <label className="acknowledge"><input type="checkbox" checked={authorized} disabled={busy} onChange={e=>authorize(e.target.checked)}/>
      I authorize this check on the disposable local target shown above.</label>
    <button type="submit" className="primary" disabled={busy || !confirmed || !authorized}>Evaluate reviewed check</button>
  </form>;
}
