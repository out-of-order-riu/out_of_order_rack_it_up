const placeholderKey = 'your-groq-api-key-here';
const verdicts = ['likely-real', 'likely-noise', 'unclear'];

export const maxFindings = 40;

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const list = (value, count, max) => (Array.isArray(value) ? value.slice(0, count).map(item => text(item, max)) : []);

const system = `You are a QA analyst reviewing results from a scanner that finds timing bugs (race conditions, duplicate submits, stuck spinners, out-of-order responses) in web apps.
You get a JSON list of findings. Do three things:
1. Group findings that share one root cause (same bug type and behaviour, possibly on different pages). Every finding id must appear in exactly one group.
2. Judge each group: "likely-real", "likely-noise" or "unclear". Evidence for real: reproduced in all runs, a concrete state diff, console or page errors. Evidence for noise: low reproduction, no diff, cosmetic difference.
3. Explain each group in plain English for a non-expert: what happens, who it hurts, why it happens.
Reply with JSON only: {"groups":[{"title":string,"findingIds":[string],"explanation":string,"verdict":"likely-real"|"likely-noise"|"unclear","verdictReason":string}]}`;

// Keeps only what the UI needs and drops ids the model invented; ungrouped findings get their own group.
export function normalizeGroups(parsed, ids) {
  const known = new Set(ids);
  const seen = new Set();
  const groups = [];
  for (const group of Array.isArray(parsed?.groups) ? parsed.groups : []) {
    const findingIds = (Array.isArray(group?.findingIds) ? group.findingIds : []).filter(id => known.has(id) && !seen.has(id));
    if (!findingIds.length) continue;
    findingIds.forEach(id => seen.add(id));
    groups.push({
      title: text(group.title, 160) || 'Untitled group',
      findingIds,
      explanation: text(group.explanation, 1200),
      verdict: verdicts.includes(group.verdict) ? group.verdict : 'unclear',
      verdictReason: text(group.verdictReason, 600),
    });
  }
  for (const id of ids) {
    if (!seen.has(id)) groups.push({ title: 'Not analyzed by AI', findingIds: [id], explanation: '', verdict: 'unclear', verdictReason: 'The model did not return this finding.' });
  }
  return groups;
}

export async function analyzeFindings(input, { env = process.env, fetchImpl = fetch } = {}) {
  const key = env.GROQ_API_KEY;
  if (!key || key === placeholderKey) {
    throw Object.assign(new Error('Set GROQ_API_KEY in dashboard/.env (copy .env.example), then restart the bridge.'), { status: 503 });
  }
  if (!Array.isArray(input) || !input.length || input.length > maxFindings) {
    throw Object.assign(new Error(`Send between 1 and ${maxFindings} findings.`), { status: 400 });
  }
  const findings = input.map(item => ({
    id: text(item?.id, 100), type: text(item?.type, 60), summary: text(item?.summary, 300),
    classification: text(item?.classification, 20), rules: list(item?.rules, 10, 100),
    page: text(item?.page, 300), journey: text(item?.journey, 200), perturbation: text(item?.perturbation, 500),
    reproduced: text(item?.reproduced, 40), diffs: list(item?.diffs, 5, 300), errors: list(item?.errors, 3, 300),
  }));
  const ids = findings.map(item => item.id);
  if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw Object.assign(new Error('Findings need unique ids.'), { status: 400 });

  const response = await fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: env.GROQ_MODEL || 'openai/gpt-oss-120b',
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify({ findings }) }],
    }),
    signal: AbortSignal.timeout(30_000),
  }).catch(error => { throw Object.assign(new Error(`Could not reach Groq: ${error.message}`), { status: 502 }); });
  if (!response.ok) {
    const detail = await response.json().then(body => body?.error?.message, () => undefined);
    throw Object.assign(new Error(`Groq request failed (HTTP ${response.status})${detail ? `: ${text(detail, 300)}` : ''}. Check GROQ_API_KEY and GROQ_MODEL.`), { status: 502 });
  }

  let parsed, tokens;
  try {
    const data = await response.json();
    parsed = JSON.parse(data.choices[0].message.content);
    tokens = Number.isInteger(data.usage?.total_tokens) ? data.usage.total_tokens : undefined;
  } catch { throw Object.assign(new Error('Groq returned an unreadable answer. Try again.'), { status: 502 }); }
  return { groups: normalizeGroups(parsed, ids), tokens };
}
