import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { openReport } from '../src/features/report/report.ts';

// Guards docs/sample-report: a recorded scan of the buggy Paper & Grain demo that the
// dashboard (or a hosted viewer) must be able to open with the real importer.
const dir = new URL('../../docs/sample-report/', import.meta.url);

test('docs/sample-report opens with the real importer and keeps its confirmed findings', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', dir), 'utf8'));
  const present = (await readdir(dir)).filter(name => /\.(json|png)$/.test(name) && name !== 'manifest.json');
  assert.deepEqual([...manifest.files].sort(), present.sort(), 'manifest.json must list exactly the bundle files');

  const files = await Promise.all(manifest.files.map(async name =>
    new File([await readFile(new URL(name, dir))], name)));
  const report = await openReport(files);

  assert.equal(report.target, 'http://127.0.0.1:5173/shop');
  assert.deepEqual(report.confirmed.map(item => item.type).sort(), ['race-reorder', 'unhandled-failure']);
  assert.equal(report.suspected.length, 0);
  assert.equal(report.unclassified.length, 0);
  assert.equal(Object.keys(report.images).length, 4, 'all four referenced screenshots are matched');
});

test('sample bundle carries no local paths or personal identifiers', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', dir), 'utf8'));
  for (const name of manifest.files.filter(file => file.endsWith('.json'))) {
    const text = await readFile(new URL(name, dir), 'utf8');
    // The drive-letter alternative must not match URL schemes such as "http://".
    assert.doesNotMatch(text, /(?<!\w)[A-Za-z]:[\\/](?![\\/])|\/Users\/|\/home\/|@[\w-]+\.\w+/, `${name} must not contain local paths or e-mail addresses`);
  }
});
