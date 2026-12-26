/**
 * tests/signals.mjs — the two soft signals behave as specified.
 *
 * Gender must never gate, and must sit below colour. Colour confidence must
 * scale the adjustment without ever turning it into a filter.
 *
 *   node tests/signals.mjs
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async (u) => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(await readFile(String(u), 'utf8')),
});

const { loadIndex, rank } = await import(`file://${ROOT}/lib/score.js`);
const { describeDelta, decorate, applyVerdicts } = await import(`file://${ROOT}/lib/present.js`);
const { mapGenderFromPath, mapSuggestedGender, mapColourFrom } = await import(`file://${ROOT}/lib/taxonomy.js`);
await loadIndex(path.join(ROOT, 'data/listings.json'));

let failed = 0;
const check = (label, cond, detail = '') => {
  if (!cond) failed++;
  console.log(`${cond ? '✓' : '✗'} ${label}${detail ? `\n    ${detail}` : ''}`);
};

const COAT = {
  name: 'Relaxed fit wool blend coat',
  brand: 'Zara',
  category: 'Outerwear',
  subcategory: 'Wool Coat',
  colour: 'Chocolate Brown',
  material: 'Wool Blend',
};

console.log('── gender is a penalty, never a gate ' + '─'.repeat(52));

const asMen = rank({ ...COAT, gender: "Men's" }, 10);
const asWomen = rank({ ...COAT, gender: "Women's" }, 10);
const noGender = rank({ ...COAT, gender: null }, 10);

check('a gendered query still returns a full page of results', asMen.length === 10 && asWomen.length === 10);
check(
  'the opposite gender is still present, only ranked lower',
  asMen.some((h) => h.listing_url && h.signals.gender_mismatch),
  `${asMen.filter((h) => h.signals.gender_mismatch).length} of 10 hits are a gender mismatch and still shown`
);
check('an unknown query gender penalises nothing', noGender.every((h) => h.signals.gender_mismatch === false));

const menIds = new Set(asMen.map((h) => h.id));
const womenIds = new Set(asWomen.map((h) => h.id));
check('flipping the query gender changes the ranking', [...menIds].join() !== [...womenIds].join());

// The stated constraint: a real same-model match must not lose to a same-gender
// near-miss. dl-301 is the exact answer and is Men's; asking as a women's page
// costs it 0.2 and it must still come first.
const exact = asWomen.findIndex((h) => h.id === 'dl-301');
check(
  'a same-model match survives a gender penalty against it',
  exact === 0,
  `dl-301 is at position ${exact + 1} when the query gender is the opposite of the listing's`
);

console.log('\n── gender weighs less than colour ' + '─'.repeat(55));

const src = await readFile(path.join(ROOT, 'lib/score.js'), 'utf8');
const w = Object.fromEntries(
  [...src.matchAll(/^\s{2}(tokens|brand|colour|gender|material):\s*([0-9.]+),/gm)].map((m) => [m[1], Number(m[2])])
);
check(`gender ${w.gender} < colour ${w.colour}`, w.gender < w.colour);
check(`gender ${w.gender} < brand ${w.brand}`, w.gender < w.brand);
check(`tokens ${w.tokens} still dominates`, w.tokens > w.colour + w.gender);

console.log('\n── colour confidence scales the adjustment ' + '─'.repeat(46));

const high = rank({ ...COAT, colour_confidence: 'high' }, 3);
const low = rank({ ...COAT, colour_confidence: 'low' }, 3);
const unknownConf = rank({ ...COAT, colour_confidence: 'unknown' }, 3);

check('high confidence keeps the full adjustment', high[0].signals.colour_scale === 1);
check('low confidence discounts it', low[0].signals.colour_scale > 0 && low[0].signals.colour_scale < 1,
  `scale ${low[0].signals.colour_scale}`);
check('an exact colour scores higher at high confidence than at low',
  high.find((h) => h.colour_match === 'exact').score > low.find((h) => h.colour_match === 'exact').score);
check('unknown confidence neutralises colour entirely', unknownConf[0].signals.colour_scale === 0);
check('no confidence level ever removes a result', high.length === low.length && low.length === unknownConf.length);

const noConf = rank({ ...COAT }, 3);
check('a caller that states no confidence is treated as structured (high)', noConf[0].signals.colour_scale === 1);

console.log('\n── extraction helpers ' + '─'.repeat(66));

check('mango product path resolves', mapGenderFromPath('/fr/fr/p/homme/manteaux/x/1/2/3') === "Men's");
check('zara product path resolves to nothing', mapGenderFromPath('/fr/en/flare-fit-jeans-p00840444.html') === null);
check('a bare /m/ is not read as men', mapGenderFromPath('/m/cart') === null);
check('audience male maps', mapSuggestedGender('male') === "Men's");
check('audience female maps', mapSuggestedGender('female') === "Women's");

const c1 = mapColourFrom([{ value: null, confidence: 'high', from: 'structured' }, { value: 'Brown', confidence: 'low', from: 'title' }]);
check('colour confidence follows the source that actually fired', c1.colour === 'Chocolate Brown' && c1.confidence === 'low', `${c1.colour} / ${c1.confidence} / ${c1.from}`);
const c2 = mapColourFrom([{ value: 'nonsense-shade', confidence: 'high', from: 'structured' }]);
check('nothing recognised is unknown, not a false high', c2.colour === null && c2.confidence === 'unknown');

console.log('\n── the Local / AI delta ' + '─'.repeat(64));

// The caption under the toggle has to describe what the model did, not what
// subtraction did. A card that rose four places because four rows above it were
// dropped has not been reordered.
{
  const L = (...ids) => ids.map((id) => ({ id }));

  const droppedOnly = describeDelta(L('a', 'b', 'c', 'd'), L('a', 'b'));
  check('dropping the tail is not a reorder', droppedOnly.removed === 2 && droppedOnly.reordered === 0,
    droppedOnly.caption);

  const droppedMiddle = describeDelta(L('a', 'b', 'c', 'd'), L('a', 'c', 'd'));
  check('a card promoted purely by a removal above it is not a reorder',
    droppedMiddle.removed === 1 && droppedMiddle.reordered === 0, droppedMiddle.caption);

  const swapped = describeDelta(L('a', 'b', 'c'), L('b', 'a', 'c'));
  check('a genuine swap counts as a reorder', swapped.removed === 0 && swapped.reordered === 2,
    swapped.caption);

  const both = describeDelta(L('a', 'b', 'c', 'd', 'e'), L('c', 'a', 'd'));
  check('drops and reorders are counted separately', both.removed === 2 && both.reordered === 2,
    both.caption);

  const unchanged = describeDelta(L('a', 'b'), L('a', 'b'));
  check('no change says so plainly', /kept all 2/.test(unchanged.caption), unchanged.caption);
}

// Both sets must be independently renderable: the toggle swaps arrays, so each
// has to carry its own reason, confidence and badge state.
{
  const product = { ...COAT, gender: null };
  const local = decorate(product, rank(product, 10));
  const verdicts = local.slice(0, 4).map((c, i) => ({
    id: c.id,
    match_type: i === 0 ? 'EXACT_MATCH' : 'CLOSE_ALTERNATIVE',
    confidence: 0.9 - i * 0.1,
    reason: `gemini reason ${i}`,
  }));
  const ai = applyVerdicts(local, verdicts);

  check('the local set keeps its own reasons', local.every((c) => c.reason && !/gemini reason/.test(c.reason)));
  check('the AI set carries gemini reasons', ai.every((c) => /gemini reason/.test(c.reason)));
  check('every AI card still carries the raw local score for Local mode',
    ai.every((c) => Number.isFinite(c.score)));
  check('every AI card knows it was verified', ai.every((c) => c.verified === true));
  check('every local card knows it was not', local.every((c) => c.verified === false));
  check('the AI set is a subset of the local set',
    ai.every((c) => local.some((l) => l.id === c.id)));
}

console.log('\n' + (failed === 0 ? '✓ both signals behave as specified' : `✗ ${failed} failing`));
process.exitCode = failed ? 1 : 0;
