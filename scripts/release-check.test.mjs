import test from 'node:test';
import assert from 'node:assert/strict';
import { decision } from './release-check.mjs';

const options = { version: '1.0.1', channel: 'latest', owner: 'team', integrity: 'sha512-example' };
const entry = version => ({ name: 'outoforder', version, dist: { integrity: options.integrity } });
function registry(version = '1.0.0', channel = 'latest') {
  return { name: 'outoforder', maintainers: [{ name: 'team' }],
    versions: { [version]: entry(version) }, 'dist-tags': { [channel]: version } };
}

test('rejects ambiguous npm view output, malformed fields and missing ownership', () => {
  for (const value of [{ ...registry(), versions: {} }, { ...registry(), 'dist-tags': {} }, null, false, '1.0.0', [registry()], { latest: '1.0.0' },
    { ...registry(), versions: [] }, { ...registry(), 'dist-tags': [] },
    { ...registry(), 'dist-tags': { latest: ['1.0.0'] } }, { ...registry(), maintainers: [] }])
    assert.throws(() => decision(value, options));
});

test('a retry requires the same bytes and channel', () => {
  assert.equal(decision(registry(), options), 'publish');
  const existing = registry(options.version);
  assert.equal(decision(existing, options), 'verified');
  assert.throws(() => decision(existing, { ...options, integrity: 'different' }), /mismatch/);
  existing.versions['1.0.0'] = entry('1.0.0');
  existing['dist-tags'].latest = '1.0.0';
  assert.throws(() => decision(existing, options), /manually/);
  assert.throws(() => decision(registry('1.0.2'), options), /advanced/);
});

test('prerelease channel advances numerically and cannot replace stable', () => {
  const pre = { ...options, version: '1.0.1-rc.10', channel: 'next' };
  assert.equal(decision(registry(), pre), 'publish');
  const withNext = version => {
    const data = registry();
    data.versions[version] = entry(version);
    data['dist-tags'].next = version;
    return data;
  };
  assert.equal(decision(withNext('1.0.1-rc.9'), pre), 'publish');
  assert.throws(() => decision(withNext('1.0.1-rc.11'), pre), /advanced/);
  assert.throws(() => decision(registry(), { ...pre, channel: 'latest' }));
});
