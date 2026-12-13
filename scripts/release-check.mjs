import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

function requireCondition(ok, message) {
  if (!ok) throw new Error(message);
}

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Same restricted SemVer grammar as the tag gate. Compare numeric fields exactly.
function parts(version, channel) {
  const match = typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(version);
  requireCondition(match && channel === (match[4] ? 'next' : 'latest'), 'Invalid version or channel');
  return [...match.slice(1, 4).map(BigInt), ['alpha','beta','rc'].indexOf(match[4]), BigInt(match[5] ?? 0)];
}

export function decision(metadata, { version, channel, owner, integrity }) {
  const target = parts(version, channel);
  requireCondition(record(metadata) && metadata.name === 'outoforder' &&
    record(metadata.versions) && record(metadata['dist-tags']), 'Expected one complete npm registry document');
  requireCondition(owner && Array.isArray(metadata.maintainers) &&
    metadata.maintainers.some(m => m?.name === owner), 'Unexpected npm ownership');
  const tags = metadata['dist-tags'];
  requireCondition(Object.hasOwn(tags, 'latest') && typeof tags.latest === 'string' &&
    Object.hasOwn(metadata.versions, tags.latest), 'Missing stable package metadata');
  if (Object.hasOwn(tags, channel)) {
    const current = parts(tags[channel], channel);
    requireCondition(Object.hasOwn(metadata.versions, tags[channel]), 'Dangling channel');
    const index = target.findIndex((n, i) => n !== current[i]);
    requireCondition(index < 0 || target[index] > current[index], 'Channel already advanced');
  }
  if (!Object.hasOwn(metadata.versions, version)) return 'publish';
  const entry = metadata.versions[version];
  requireCondition(entry?.name === metadata.name && entry.version === version &&
    integrity && entry.dist?.integrity === integrity, 'Immutable package mismatch');
  requireCondition(tags[channel] === version, 'Verify npm channel manually before retry');
  return 'verified';
}

if (import.meta.main) {
  const { VERSION: version, CHANNEL: channel, OWNER: owner } = process.env;
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync('release.tgz')).digest('base64');
  console.log(decision(JSON.parse(readFileSync(0, 'utf8')), { version, channel, owner, integrity }));
}
