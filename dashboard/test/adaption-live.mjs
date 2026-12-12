// Explicit opt-in only. One paid request per selected sanitized example.
import { analyzeCoverage } from '../server/adaption.mjs';
import examples from './advisor-examples.json' with { type: 'json' };

import { plannerCases } from './planner-cases.mjs';
const cases = { ...examples, ...plannerCases };
const selected = process.argv.slice(2);
for (const name of selected.length ? selected : Object.keys(examples)) {
  if (!Object.hasOwn(cases, name)) throw new Error('Unknown planner example');
  let returnedModel;
  try {
    const result = await analyzeCoverage(cases[name], {
      fetchImpl: async (...args) => {
        const response = await fetch(...args);
        if (response.ok) returnedModel = (await response.clone().json()).model;
        return response;
      },
    });
    console.log(JSON.stringify({ provider: 'Adaption', name, requestedModel: process.env.ADAPTION_MODEL,
      returnedModel, ...result }, null, 2));
  } catch (error) {
    console.error(name, error.message);
    process.exitCode = 1;
    if (error.status === 503) break;
  }
}
