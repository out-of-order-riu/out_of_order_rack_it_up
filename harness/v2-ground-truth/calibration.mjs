// Calibration scorecard: grade the latest completed verdict of every labelled case against the frozen label set.
// Usage (after `npm run build`): node harness/v2-ground-truth/calibration.mjs <manifest.v2.json>...
// Reads the ledger and evidence under OUTOFORDER_HOME (or ~/.outoforder/v2). Changes nothing.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = (p) => import(pathToFileURL(path.join(here, '../../dist/v2', p)).href);
const { gradeRun } = await dist('domain/grading.js');
const { ManifestSchema } = await dist('domain/schemas.js');
const { openLedger } = await dist('ledger/ledger.js');
const { openEvidenceStore } = await dist('evidence/store.js');
const { dataDir } = await dist('cli/test.js');

const FROZEN_DIGEST = '3958aeda2bd5e6dc03ca8af023e8279f48dcbe5e67be0ae81f5592a407e3cd0a';
const labels = JSON.parse(readFileSync(path.join(here, 'labels/calibration-v1.json'), 'utf8'));
const wanted = new Set(labels.labels.filter(l => !l.excluded).map(l => l.caseId));

const manifests = process.argv.slice(2);
if (!manifests.length) throw Error('usage: calibration.mjs <manifest.v2.json>...');
const home = dataDir();
const ledger = openLedger(path.join(home, 'ledger.sqlite'));
const store = openEvidenceStore(path.join(home, 'evidence'));
const picked = new Map();
try {
  for (const file of manifests) {
    const { project } = ManifestSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    // Newest first; the first completed verdict per case wins. Nothing older is used to replace it.
    for (const job of ledger.listJobs(project, { limit: 500 }).filter(j => j.state === 'completed')) {
      for (const c of await store.listCases(job.id)) {
        if (!wanted.has(c.id) || picked.has(c.id)) continue;
        picked.set(c.id, { jobId: job.id, verdict: await store.readVerdict(job.id, c.id).catch(() => null) });
      }
    }
  }
} finally {
  ledger.close();
}

const card = gradeRun(labels, FROZEN_DIGEST, [...picked.values()].flatMap(p => p.verdict ? [p.verdict] : []));
const pct = (r) => r.value === null ? 'n/a' : `${r.num}/${r.den} (${(r.value * 100).toFixed(0)}%` + (r.wilson95 ? `, 95% CI ${r.wilson95.map(x => (x * 100).toFixed(0)).join('–')}%)` : ')');
console.log(`label digest ${card.labelDigest} · grading v${card.gradingVersion}`);
for (const g of card.cases) {
  const v = picked.get(g.caseId)?.verdict;
  const detail = v?.disposition === 'inconclusive' || v?.disposition === 'inapplicable' ? ` ${v.code}` : '';
  console.log(`  ${g.caseId.padEnd(22)} ${g.expected.padEnd(8)} ${(g.disposition ?? 'none') + detail}`.padEnd(78) + ` → ${g.outcome}  ${picked.get(g.caseId)?.jobId ?? ''}`);
}
console.log(`end-to-end recall       ${pct(card.endToEndRecall)}`);
console.log(`false confirmation rate ${pct(card.falseConfirmationRate)}` + (card.zeroFalseConfirmationUpperBound === null ? '' : ` (upper bound ${(card.zeroFalseConfirmationUpperBound * 100).toFixed(0)}%)`));
console.log(`precision               ${pct(card.precision)}`);
console.log(`fixed counterparts      ${pct(card.fixedCounterparts)}`);
console.log(`inconclusive rate       ${pct(card.inconclusiveRate)}`);
console.log(`suspected alerts        ${card.suspectedAlerts}`);
console.log(`family cap breaches     ${card.familyCapBreaches.map(b => `${b.cohort}:${b.family} ${(b.share * 100).toFixed(0)}%`).join(', ') || 'none'}`);
