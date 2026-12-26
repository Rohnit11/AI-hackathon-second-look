/**
 * tests/gemini-parse.mjs — the Gemini response parser against hostile input.
 *
 * The whole point of this layer is that it cannot break the demo, so the
 * parser gets the nastiest things a model plausibly returns: fences, prose
 * before and after, truncated output, ids we never sent, junk match types,
 * confidences outside 0-1, a 40-word reason, and an object where an array
 * was asked for. Nothing here may throw.
 *
 *   node tests/gemini-parse.mjs
 */

import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { extractJsonArray, sanitise, orderVerdicts } = await import(`file://${ROOT}/lib/gemini.js`);

const ALLOWED = new Set(['ls-0001', 'ls-0002', 'ls-0003']);
const good = '{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":0.9,"reason":"Same camel coat"}';

const CASES = [
  ['plain array', `[${good}]`, 1],
  ['```json fence', '```json\n[' + good + ']\n```', 1],
  ['bare ``` fence', '```\n[' + good + ']\n```', 1],
  ['prose before', 'Here are my results:\n[' + good + ']', 1],
  ['prose after', '[' + good + ']\nHope this helps!', 1],
  ['prose both sides', 'Sure thing.\n```json\n[' + good + ']\n```\nLet me know!', 1],
  ['truncated json', '[' + good.slice(0, 30), 0],
  ['empty string', '', 0],
  ['null', null, 0],
  ['not a string', { a: 1 }, 0],
  ['object not array', good, 0],
  ['array of junk', '[1, 2, "three", null]', 0],
  ['unknown id', '[{"id":"ls-9999","match_type":"EXACT_MATCH","confidence":1,"reason":"x"}]', 0],
  ['bad match_type', '[{"id":"ls-0001","match_type":"PERFECT","confidence":1,"reason":"x"}]', 0],
  ['lowercase match_type', '[{"id":"ls-0001","match_type":"exact_match","confidence":1,"reason":"x"}]', 1],
  ['confidence out of range', '[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":7,"reason":"x"}]', 1],
  ['confidence not a number', '[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":"high","reason":"x"}]', 1],
  ['missing reason', '[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":0.5}]', 1],
  ['duplicate ids', `[${good},${good}]`, 1],
  ['nested brackets in reason', '[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":0.5,"reason":"coat [sic] wool"}]', 1],
];

let failed = 0;
for (const [label, input, expected] of CASES) {
  let got;
  try {
    got = sanitise(extractJsonArray(input), ALLOWED);
  } catch (err) {
    console.log(`✗ ${label.padEnd(26)} THREW: ${err.message}`);
    failed++;
    continue;
  }
  const ok = got.length === expected;
  if (!ok) failed++;
  console.log(`${ok ? '✓' : '✗'} ${label.padEnd(26)} ${got.length} row(s), expected ${expected}`);
}

// Clamping and truncation.
const clamp = sanitise(
  extractJsonArray('[{"id":"ls-0001","match_type":"EXACT_MATCH","confidence":7,"reason":"' +
    'word '.repeat(40).trim() + '"}]'),
  ALLOWED
)[0];
const clampOk = clamp.confidence === 1 && clamp.reason.split(' ').length === 12;
if (!clampOk) failed++;
console.log(`${clampOk ? '✓' : '✗'} ${'clamp + truncate'.padEnd(26)} confidence ${clamp.confidence}, reason ${clamp.reason.split(' ').length} words`);

// Ordering: NOT_RELEVANT dropped, then type, then confidence.
const ordered = orderVerdicts([
  { id: 'a', match_type: 'CLOSE_ALTERNATIVE', confidence: 0.99, reason: '' },
  { id: 'b', match_type: 'NOT_RELEVANT', confidence: 1, reason: '' },
  { id: 'c', match_type: 'EXACT_MATCH', confidence: 0.4, reason: '' },
  { id: 'd', match_type: 'SAME_MODEL_DIFFERENT_COLOUR', confidence: 0.2, reason: '' },
  { id: 'e', match_type: 'EXACT_MATCH', confidence: 0.8, reason: '' },
]);
const orderOk = ordered.map((v) => v.id).join('') === 'ecda';
if (!orderOk) failed++;
console.log(`${orderOk ? '✓' : '✗'} ${'drop + sort'.padEnd(26)} ${ordered.map((v) => v.id).join(' ')} (expected e c d a)`);

console.log(failed === 0 ? `\n✓ all ${CASES.length + 2} parser cases pass` : `\n✗ ${failed} failing`);
process.exitCode = failed ? 1 : 0;
