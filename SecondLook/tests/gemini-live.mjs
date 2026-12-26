/**
 * tests/gemini-live.mjs — one REAL call, with everything the response said.
 *
 *   GEMINI_API_KEY=... node tests/gemini-live.mjs
 *   GEMINI_API_KEY=... GEMINI_MODEL=gemini-3.6-flash node tests/gemini-live.mjs
 *   GEMINI_API_KEY=... node tests/gemini-live.mjs --compare-shapes
 *
 * Everything else in tests/ stubs the network. This does not: it exists because
 * "model did not return a JSON array" cannot be attributed from a stub, and the
 * three candidate causes — a rejected request shape, thinking eating the output
 * budget, or genuinely well-formed-but-different output — are told apart by the
 * raw body, finishReason and usageMetadata, nothing else.
 *
 * --compare-shapes sends the OLD generationConfig alongside the current one and
 * prints both replies. That is the direct proof of which contract the API
 * honours, and it costs two requests against a 5-15 rpm free tier.
 *
 * Spends real quota. One call, or two with --compare-shapes.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { loadKey, describeKey } = await import(`file://${ROOT}/tools/local-key.mjs`);
const keyInfo = await loadKey();
const KEY = keyInfo.key;
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.6-flash';
const COMPARE = process.argv.includes('--compare-shapes');

if (!KEY) {
  console.error(`
No key found${keyInfo.note ? ` — ${keyInfo.note}` : ''}.

The extension keeps its key in chrome.storage.local (the Options page), which
this script cannot read. Either put it in config.local.js, which is gitignored:

    GEMINI_API_KEY: 'AIza…',

and just run   node tests/gemini-live.mjs

or pass it for one command:

    GEMINI_API_KEY=<the real key> node tests/gemini-live.mjs
`);
  process.exit(2);
}

const listingsJson = await readFile(path.join(ROOT, 'data/listings.json'), 'utf8');
globalThis.fetch = globalThis.fetch;
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) =>
  String(u).startsWith('http') ? realFetch(u, init) : { ok: true, status: 200, json: async () => JSON.parse(listingsJson) };

const { loadIndex, rank } = await import(`file://${ROOT}/lib/score.js`);
const { verify } = await import(`file://${ROOT}/lib/gemini.js`);
await loadIndex(path.join(ROOT, 'data/listings.json'));

const PRODUCT = {
  name: 'Pull Regular Fit à la finition brossée',
  name_en: 'Crew Neck Jumper',
  brand: 'H&M',
  category: 'Knitwear',
  subcategory: 'Crew Neck Jumper',
  colour: 'Navy',
  material: 'Acrylic',
  price: 29.99,
};
const listings = rank(PRODUCT, 10);

const rule = (t) => `\n${'─'.repeat(90)}\n${t}\n${'─'.repeat(90)}`;

function dump(a) {
  console.log(`  rung                ${a.rung}`);
  console.log(`  HTTP                ${a.httpStatus ?? '—'} ${a.httpStatusText ?? ''}`);
  if (a.transportError) console.log(`  transport error     ${a.transportError}`);
  console.log(`  generationConfig    ${JSON.stringify(a.generationConfig)}`);
  console.log(`  finishReason        ${a.finishReason ?? '—'}`);
  console.log(`  parts               ${a.partCount}`);
  console.log(`  modelVersion        ${a.modelVersion ?? '—'}`);
  console.log(`  usageMetadata       ${JSON.stringify(a.usageMetadata)}`);
  console.log(`  promptFeedback      ${JSON.stringify(a.promptFeedback)}`);
  console.log(`  modelText (${String(a.modelText ?? '').length} chars)`);
  console.log(`    ${JSON.stringify(a.modelText ?? '')}`);
  console.log(`  RAW BODY, verbatim:`);
  console.log(String(a.rawBody ?? '').split('\n').map((l) => `    ${l}`).join('\n'));
}

console.log(rule(`ONE LIVE CALL — model ${MODEL}, ${listings.length} listings`));
const result = await verify({ product: PRODUCT, listings, apiKey: KEY, model: MODEL, timeoutMs: 30000 });

for (const [i, a] of result.debug.attempts.entries()) {
  console.log(`\nATTEMPT ${i + 1}`);
  dump(a);
}

console.log(rule('VERDICT'));
if (result.ok) {
  console.log(`  OK — ${result.verdicts.length} verdicts in ${result.ms}ms, on rung "${result.debug.rungUsed}".`);
  if (result.debug.rungUsed !== 'full') {
    console.log('  NOTE: it needed a fallback rung, so the API rejected something in');
    console.log('  the full generationConfig. The 400 body above says which field.');
  }
} else {
  console.log(`  FAILED — ${result.reason}`);
  const last = result.debug.attempts.at(-1);
  const thoughts = last?.usageMetadata?.thoughtsTokenCount ?? 0;
  console.log('\n  Which of the three causes:');
  console.log(`    request shape   ${result.debug.attempts.some((a) => a.httpStatus === 400) ? 'YES — a 400 above names the field' : 'no 400 seen'}`);
  console.log(`    thinking budget ${last?.finishReason === 'MAX_TOKENS' ? `YES — MAX_TOKENS with ${thoughts} thought tokens` : `no — finishReason ${last?.finishReason ?? '—'}`}`);
  console.log(`    other           ${last?.httpStatus === 200 && last?.finishReason !== 'MAX_TOKENS' ? 'YES — 200 and not truncated, read modelText above' : 'no'}`);
}

// ---------------------------------------------------------------------------
// The old shape against the new one
// ---------------------------------------------------------------------------

if (COMPARE) {
  console.log(rule('SHAPE COMPARISON — the old generationConfig vs the current one'));

  const body = (generationConfig) => ({
    contents: [{ role: 'user', parts: [{ text: 'Reply with only the JSON array [1,2,3].' }] }],
    generationConfig,
  });

  const shapes = [
    ['OLD  thinkingLevel at the top level, lower-case', { temperature: 0, maxOutputTokens: 2048, thinkingLevel: 'low' }],
    ['NEW  thinkingConfig.thinkingLevel = MINIMAL', { temperature: 0, maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: 'MINIMAL' } }],
  ];

  for (const [label, generationConfig] of shapes) {
    const res = await realFetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`,
      { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY }, body: JSON.stringify(body(generationConfig)) }
    );
    const raw = await res.text();
    console.log(`\n${label}`);
    console.log(`  sent  ${JSON.stringify(generationConfig)}`);
    console.log(`  HTTP  ${res.status} ${res.statusText}`);
    console.log(`  body  ${raw.slice(0, 700)}`);
    await new Promise((r) => setTimeout(r, 4000)); // stay inside the free tier
  }
}

console.log('');
