import type { Finding } from './report';

export type Request = NonNullable<Finding['baselineRequests']>[number];

export function shortRequest(event: Request) {
  try {
    const url = new URL(event.url, 'http://local.invalid');
    return `${event.method} ${url.pathname}${url.search}`;
  } catch {
    return `${event.method} ${event.url}`;
  }
}

export function deliveryTime(event: Request) {
  return event.completed === true && event.deliveredAt !== undefined &&
    (event.sentAt === undefined || event.deliveredAt >= event.sentAt)
    ? event.deliveredAt : undefined;
}

export function inversions(events: readonly Request[]) {
  const result: { earlier: number; later: number }[] = [];
  events.forEach((earlier, i) => events.forEach((later, j) => {
    const a = deliveryTime(earlier);
    const b = deliveryTime(later);
    if (i !== j && a !== undefined && b !== undefined &&
        earlier.sentAt !== undefined && later.sentAt !== undefined &&
        earlier.sentAt < later.sentAt && a > b) result.push({ earlier: i, later: j });
  }));
  return result;
}

export function eventState(event: Request) {
  if (event.failedMode) return event.failedMode === 'timeout' ? 'Timed out' : `Failed: ${event.failedMode}`;
  if (deliveryTime(event) === undefined) return 'Pending / completion unconfirmed';
  return event.status === undefined ? 'Delivered' : `HTTP ${event.status}`;
}
