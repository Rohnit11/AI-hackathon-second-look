/**
 * tests/gemini-diagnostics.mjs — the Gemini failure paths, with a stubbed API.
 *
 * Proves two things without needing a real key:
 *
 *   1. The Test button's probe produces listings. It stopped doing that when the
 *      categories were flattened — the probe still said "Women's Outerwear", the
 *      strict filter returned nothing, and verify() reported "no candidates"
 *      before any HTTP request was made. That string read like an API error and
 *      cost an afternoon, so it is now a regression test.
 *
 *   2. Every failure shape surfaces the full raw body rather than a summary:
 *      404, a 400 that rejects responseSchema, MAX_TOKENS with thought tokens,
 *      a blocked prompt, and success.
 *
 *   node tests/gemini-diagnostics.mjs
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const listingsJson = await readFile(path.join(ROOT, 'data/listings.json'), 'utf8');

globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => JSON.parse(listingsJson) });
const { loadIndex, rank, catalogueCategories } = await import(`file://${ROOT}/lib/score.js`);
await loadIndex('data/listings.json');

const { verify } = await import(`file://${ROOT}/lib/gemini.js`);

const PROBE = {
  name: 'Double breasted camel wool coat',
  brand: 'Zara',
  category: 'Outerwear',
  subcategory: 'Wool Coat',
  colour: 'Camel',
  material: 'Wool Blend',
  price: 129,
};

let failed = 0;
const check = (label, cond, detail = '') => {
  if (!cond) failed++;
  console.log(`${cond ? '✓' : '✗'} ${label}${detail ? `\n    ${detail}` : ''}`);
};

/** Replaces fetch with a canned HTTP reply and records what was sent. */
function stub(replies) {
  const sent = [];
  const queue = [...replies];
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: JSON.parse(init.body), headers: init.headers });
    const r = queue.shift() ?? queue[queue.length - 1];
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      statusText: r.statusText ?? '',
      text: async () => r.body,
    };
  };
  return sent;
}

const reply = (obj) => JSON.stringify(obj);

console.log('── the probe ' + '─'.repeat(76));

const stale = rank({ ...PROBE, category: "Women's Outerwear" }, 3);
check('the old probe category returns 0 listings (this was the bug)', stale.length === 0);

const live = rank(PROBE, 3);
check(`the fixed probe returns listings`, live.length === 3, `ids: ${live.map((l) => l.id).join(', ')}`);
check(`catalogue covers ${catalogueCategories().join(', ')}`, catalogueCategories().includes('Outerwear'));

console.log('\n── no listings: must not touch the network ' + '─'.repeat(46));

let touched = false;
globalThis.fetch = async () => {
  touched = true;
  throw new Error('should not be called');
};
let r = await verify({ product: PROBE, listings: [], apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('no HTTP request is made', touched === false);
check('reason says so out loud', /no request was made to Gemini/.test(r.reason), r.reason);
check('debug records where it stopped', r.debug.stoppedBefore === 'request');

console.log('\n── 404: model not available for this key ' + '─'.repeat(48));

let sent = stub([
  {
    status: 404,
    statusText: 'Not Found',
    body: reply({ error: { code: 404, message: 'models/gemini-3.6-flash is not found for API version v1beta', status: 'NOT_FOUND' } }),
  },
]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('fails with the model name and a fallback that is not itself', /not found for this key/.test(r.reason) && /try gemini-2\.5-flash/.test(r.reason), r.reason);
check('raw body is kept verbatim', r.debug.attempts[0].rawBody.includes('is not found for API version'));
check('no pointless retry on a 404', r.debug.attempts.length === 1);

console.log('\n── 400 rejecting responseSchema: retry without it ' + '─'.repeat(39));

sent = stub([
  {
    status: 400,
    statusText: 'Bad Request',
    body: reply({ error: { code: 400, message: 'Invalid JSON payload received. Unknown name "responseSchema" at \'generation_config\'', status: 'INVALID_ARGUMENT' } }),
  },
  {
    status: 200,
    body: reply({
      candidates: [{ content: { parts: [{ text: '[{"id":"' + live[0].id + '","match_type":"EXACT_MATCH","confidence":0.9,"reason":"Same camel wool coat"}]' }] }, finishReason: 'STOP', safetyRatings: [] }],
      usageMetadata: { promptTokenCount: 610, candidatesTokenCount: 44, thoughtsTokenCount: 0, totalTokenCount: 654 },
      modelVersion: 'gemini-3.6-flash',
    }),
  },
]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('retries once', r.debug.attempts.length === 2);
check('first attempt carried responseSchema', Boolean(sent[0].body.generationConfig.responseSchema));
check('retry dropped it', !('responseSchema' in sent[1].body.generationConfig));
check('and the call then succeeds', r.ok === true, `${r.verdicts?.length} verdict(s)`);
check('both raw bodies are kept', r.debug.attempts.every((a) => typeof a.rawBody === 'string'));

console.log('\n── thinking eats the budget ' + '─'.repeat(61));

stub([
  {
    status: 200,
    body: reply({
      candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS', safetyRatings: [] }],
      usageMetadata: { promptTokenCount: 610, thoughtsTokenCount: 2048, totalTokenCount: 2658 },
      modelVersion: 'gemini-3.6-flash',
    }),
  },
]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('named as a thinking-budget exhaustion, not a generic empty', /MAX_TOKENS/.test(r.reason) && /thought tokens/.test(r.reason), r.reason);
check('thoughtsTokenCount is in the dump', r.debug.attempts[0].usageMetadata.thoughtsTokenCount === 2048);

console.log('\n── blocked prompt ' + '─'.repeat(71));

stub([
  {
    status: 200,
    body: reply({ promptFeedback: { blockReason: 'SAFETY', safetyRatings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', probability: 'HIGH' }] } }),
  },
]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('reports the block reason', /prompt blocked: SAFETY/.test(r.reason), r.reason);
check('safetyRatings survive into the dump', Array.isArray(r.debug.attempts[0].safetyRatings));

console.log('\n── thinking config is model-aware ' + '─'.repeat(55));

// The shape here is dictated by the v1beta discovery document, not by taste:
// GenerationConfig has no `thinkingLevel` property at all, and ThinkingConfig's
// thinkingLevel is an enum whose names are MINIMAL/LOW/MEDIUM/HIGH. Sending
// `{ thinkingLevel: 'low' }` at the top level — which this file used to assert
// as correct — is an unknown field AND a bad enum name, and it 400s.
const ok200 = () => [{ status: 200, body: reply({ candidates: [{ content: { parts: [{ text: '[]' }] }, finishReason: 'STOP' }] }) }];

sent = stub(ok200());
await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('gemini-3.x nests thinkingLevel in thinkingConfig', sent[0].body.generationConfig.thinkingConfig?.thinkingLevel === 'MINIMAL');
check('and never puts thinkingLevel at the top level', !('thinkingLevel' in sent[0].body.generationConfig));

sent = stub(ok200());
await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-2.5-flash' });
check('gemini-2.5 gets thinkingBudget 0', sent[0].body.generationConfig.thinkingConfig?.thinkingBudget === 0);
check('and never thinkingLevel', !('thinkingLevel' in (sent[0].body.generationConfig.thinkingConfig ?? {})));

sent = stub(ok200());
await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'some-future-model' });
check('an unknown model gets neither', !('thinkingLevel' in sent[0].body.generationConfig) && !('thinkingConfig' in sent[0].body.generationConfig));
check('maxOutputTokens leaves room for thinking', sent[0].body.generationConfig.maxOutputTokens >= 8192);

console.log('\n── the regression: a 400 about thinking must not un-pin thinking ' + '─'.repeat(25));

// Exactly the live failure. The API rejects the thinking field; the retry must
// keep thinking pinned, because Gemini 3's default level eats the budget.
const unknownField = JSON.stringify({
  error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Invalid JSON payload received. Unknown name "thinkingLevel" at \'generation_config\': Cannot find field.' },
});
sent = stub([{ status: 400, statusText: 'Bad Request', body: unknownField }, ...ok200()]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('retries after a 400 naming a generationConfig field', sent.length === 2, `${sent.length} request(s)`);
check('the retry drops responseSchema', !('responseSchema' in sent[1].body.generationConfig));
check('but KEEPS thinking pinned', sent[1].body.generationConfig.thinkingConfig?.thinkingLevel === 'MINIMAL');
check('and still reserves the full budget', sent[1].body.generationConfig.maxOutputTokens >= 8192);
check('the rung that worked is recorded', r.debug.rungUsed === 'no-schema', String(r.debug.rungUsed));

console.log('\n── truncated JSON is reported as a budget problem ' + '─'.repeat(40));

// Non-empty text that will not parse, with MAX_TOKENS on the clock. This is the
// shape the user saw as a bare "model did not return a JSON array".
sent = stub([{ status: 200, body: reply({
  candidates: [{ content: { parts: [{ text: '[{"id":"ls-0001","match_type":"EXACT_MATCH","conf' }] }, finishReason: 'MAX_TOKENS' }],
  usageMetadata: { promptTokenCount: 610, thoughtsTokenCount: 7900, totalTokenCount: 8510 },
}) }]);
r = await verify({ product: PROBE, listings: live, apiKey: 'AIza-test', model: 'gemini-3.6-flash' });
check('says it was cut off, not merely unparseable', /CUT OFF/.test(r.reason), r.reason);
check('names it a budget problem', /budget problem, not a parsing one/.test(r.reason));
check('reports the thought tokens spent', /7900/.test(r.reason));
check('the key goes in a header, never the URL', sent[0].headers['x-goog-api-key'] === 'AIza-test' && !sent[0].url.includes('AIza-test'));

console.log('\n── stale worker detection ' + '─'.repeat(63));

// Chrome re-reads the options page but not the service worker, so a fresh page
// can end up talking to a worker running older code. That looked exactly like
// an API bug once; now it is detectable.
{
  const files = new Map([['background.js', 'A'], ['lib/gemini.js', 'B']]);
  globalThis.chrome = { runtime: { getURL: (p) => p } };
  globalThis.fetch = async (p) => (files.has(p) ? { ok: true, text: async () => files.get(p) } : { ok: false });

  const build = await import(`file://${ROOT}/lib/build.js`);
  build.WORKER_SOURCES.length = 0;
  build.WORKER_SOURCES.push('background.js', 'lib/gemini.js');

  const a = await build.sourceFingerprint();
  check('the same sources hash the same', a === (await build.sourceFingerprint()));

  files.set('background.js', 'A edited');
  check('an edited source changes the hash', (await build.sourceFingerprint()) !== a);

  files.delete('lib/gemini.js');
  check('an unreadable source returns null, not a false alarm', (await build.sourceFingerprint()) === null);
}

// Every module the worker imports has to be fingerprinted, or an edit to it
// would go undetected.
{
  const bg = await readFile(path.join(ROOT, 'background.js'), 'utf8');
  const buildSrc = await readFile(path.join(ROOT, 'lib/build.js'), 'utf8');
  const imports = [...bg.matchAll(/from '\.\/([^']+)'/g)].map((m) => m[1]);
  const listed = buildSrc.match(/WORKER_SOURCES = \[([^\]]*)\]/)[1]
    .split(',')
    .map((x) => x.trim().replace(/'/g, ''))
    .filter(Boolean);
  const missing = imports.filter((i) => !listed.includes(i));
  check('every worker import is in WORKER_SOURCES', missing.length === 0, missing.join(', '));
}

// The decision itself. This is the logic that failed twice: the first version
// asked the stale worker whether it was stale, so the one case it existed for
// was the one case it could not see.
{
  const { assessWorker } = await import(`file://${ROOT}/lib/build.js`);
  const V = '0.2.1';

  const noAnswer = assessWorker({ pageVersion: V, error: 'The message port closed before a response was received.' });
  check('an unanswered SL_WORKER_INFO counts as stale', noAnswer.stale === true, noAnswer.why);

  const empty = assessWorker({ pageVersion: V, info: undefined });
  check('no info at all counts as stale', empty.stale === true);

  const older = assessWorker({ pageVersion: V, info: { version: '0.2.0' } });
  check('a version mismatch counts as stale', older.stale === true, older.why);

  const drifted = assessWorker({ pageVersion: V, info: { version: V, freshness: { stale: true } } });
  check('a worker that booted before the files were written counts as stale', drifted.stale === true);

  const noDiag = assessWorker({ pageVersion: V, info: { version: V }, replyHasDiagnostics: false });
  check('a Test reply with no diagnostics counts as stale', noDiag.stale === true, noDiag.why);

  const healthy = assessWorker({ pageVersion: V, info: { version: V, freshness: { stale: false } }, replyHasDiagnostics: true });
  check('a matching, fresh worker is not flagged', healthy.stale === false);

  // The exact reply shape from the screenshots: {ok:false, reason:'no candidates'}.
  const observed = assessWorker({ pageVersion: V, info: { version: V }, replyHasDiagnostics: false });
  check('the reply shape actually seen in Chrome is caught', observed.stale === true);
}

// The page and the manifest must agree on the version, or the check that
// compares them is meaningless.
{
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'manifest.json'), 'utf8'));
  const settings = await readFile(path.join(ROOT, 'settings/settings.js'), 'utf8');
  check(`manifest is v${manifest.version}`, /^\d+\.\d+\.\d+$/.test(manifest.version));
  check('the page reads its version from the manifest, not a literal',
    /getManifest\(\)\.version/.test(settings));
}

console.log('\n' + (failed === 0 ? '✓ every failure path reports the raw response' : `✗ ${failed} failing`));
process.exitCode = failed ? 1 : 0;
