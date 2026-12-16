import type { Finding } from './report';
import { deliveryTime, eventState, inversions, shortRequest } from './timeline';

type Events = Finding['baselineRequests'];
const left = 240;
const plot = 680;
const width = 970;

function axisMaximum(baseline: Events, failing: Events) {
  const values = [...(baseline ?? []), ...(failing ?? [])].flatMap(event =>
    [event.sentAt, deliveryTime(event)].filter((value): value is number => value !== undefined));
  return Math.max(1, ...values);
}

function Panel({ name, events, max }: { name: string; events: Events; max: number }) {
  if (events === undefined) return <section className="timeline-panel"><h3>{name}</h3><p className="muted">Request evidence unavailable.</p></section>;
  if (!events.length) return <section className="timeline-panel"><h3>{name}</h3><p className="muted">No request events recorded.</p></section>;
  const pairs = inversions(events);
  const inverted = new Set(pairs.flatMap(pair => [pair.earlier, pair.later]));
  const hasFailures = events.some(event => Boolean(event.failedMode));
  const x = (time: number) => left + time / max * plot;
  const height = 55 + events.length * 46;
  return <section className="timeline-panel" aria-label={`${name} request timeline`}>
    <h3>{name}</h3>
    <p className="timeline-direction">Direction: Earlier (0 ms) → Later ({max} ms) from journey start</p>
    <div className="timeline-scroll">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${name}: ${events.length} requests on a 0 to ${max} millisecond axis`}>
        <line x1={left} y1="25" x2={left + plot} y2="25" stroke="#68737c" />
        {[0, .25, .5, .75, 1].map(fraction => <g key={fraction}>
          <line x1={x(max * fraction)} x2={x(max * fraction)} y1="20" y2={height - 5} stroke="#30363b" />
          <text x={x(max * fraction)} y="15" textAnchor="middle" className="axis-label">{Math.round(max * fraction)} ms</text>
        </g>)}
        {events.map((event, index) => {
          const y = 53 + index * 46;
          const delivered = deliveryTime(event);
          const isInverted = inverted.has(index);
          const isFailed = Boolean(event.failedMode);
          const color = isInverted ? '#e38c92' : isFailed ? '#d5a76c' : '#67a6ff';
          const label = shortRequest(event);
          const state = eventState(event);
          return <g key={`${event.index}-${index}`}>
            <title>{`${label}; ${event.sentAt === undefined ? 'send time unavailable' : `sent ${event.sentAt} ms`}; ${delivered === undefined ? 'delivery unavailable' : `delivered ${delivered} ms`}; ${delivered === undefined || event.sentAt === undefined ? 'duration unavailable' : `duration ${delivered - event.sentAt} ms`}; ${state}`}</title>
            <text x="4" y={y + 4} className="lane-label">{label.length > 29 ? `${label.slice(0, 26)}…` : label}</text>
            {delivered !== undefined && event.sentAt !== undefined && <line x1={x(event.sentAt)} x2={x(delivered)} y1={y} y2={y} stroke={color} strokeWidth="9" strokeLinecap="round" />}
            {event.sentAt !== undefined && <circle cx={x(event.sentAt)} cy={y} r="6" fill="#141618" stroke={color} strokeWidth="2" />}
            {delivered !== undefined && (isInverted
              ? <polygon points={`${x(delivered)},${y - 6} ${x(delivered) + 6},${y} ${x(delivered)},${y + 6} ${x(delivered) - 6},${y}`} fill={color} />
              : isFailed
                ? <polygon points={`${x(delivered)},${y - 6} ${x(delivered) + 6},${y + 5} ${x(delivered) - 6},${y + 5}`} fill={color} />
                : <circle cx={x(delivered)} cy={y} r="5" fill={color} />)}
            <text x={left + plot + 10} y={y + 4} className="state-label">{state}</text>
          </g>;
        })}
      </svg>
    </div>
    <ul className="timeline-details">{events.map((event, index) => <li key={`${event.index}-${index}`}>
      <code>{shortRequest(event)}</code> · {event.sentAt === undefined ? 'send time unavailable' : `sent ${event.sentAt} ms`} · {deliveryTime(event) === undefined
        ? 'delivery unavailable, duration unavailable'
        : `delivered ${deliveryTime(event)} ms, ${event.sentAt === undefined ? 'duration unavailable' : `${deliveryTime(event)! - event.sentAt} ms duration`}`} · {eventState(event)}
    </li>)}</ul>
    {pairs.length > 0 && <div className="inversions"><strong>Delivery inversions</strong><ul>{pairs.map(({ earlier, later }) =>
      <li key={`${earlier}-${later}`}>{shortRequest(events[earlier])} was sent before {shortRequest(events[later])}, but delivered after it.</li>)}</ul>
      <p className="timeline-explanation">Plain-English reading: an earlier request arrived after a newer one. If the page renders whichever reply arrives last, older data can overwrite newer state. Delivery order alone does not establish a bug — check the diff and violated rule above.</p></div>}
    {hasFailures && <p className="timeline-explanation">One or more requests failed or timed out in this sequence. Check whether loading indicators cleared and recovery UI appeared.</p>}
  </section>;
}

export function RequestTimeline({ baseline, failing }: { baseline: Events; failing: Events }) {
  const max = axisMaximum(baseline, failing);
  return <div className="request-timeline">
    <p className="muted">Times are relative to the start of each journey (0 ms → later). Both panels share the same millisecond scale.</p>
    <p className="timeline-legend" aria-label="Timeline legend">
      <span className="legend-send">○ Sent</span>
      <span className="legend-delivery">● Delivered</span>
      <span className="legend-inversion">◆ Delivery inversion</span>
      <span className="legend-failure">▲ Request failure</span>
    </p>
    <Panel name="Baseline" events={baseline} max={max} />
    <Panel name="Failing" events={failing} max={max} />
  </div>;
}
