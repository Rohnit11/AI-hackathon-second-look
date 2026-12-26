/**
 * tests/make-fixture.mjs — regenerates tests/fixture.js for panel-preview.html.
 *
 * Produces two payloads through the real pipeline: the local one, and the same
 * one after applyVerdicts() with hand-written verdicts standing in for Gemini,
 * so the "Verified by AI" state can be looked at without spending quota.
 *
 *   node tests/make-fixture.mjs
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = async (u) => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(await readFile(String(u), 'utf8')),
});

const { loadIndex, rank } = await import(`file://${ROOT}/lib/score.js`);
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate, applyVerdicts, stageNote, describeDelta } = await import(`file://${ROOT}/lib/present.js`);
const { impactFor, IMPACT_SOURCE } = await import(`file://${ROOT}/lib/impact.js`);
const { sanitise, orderVerdicts } = await import(`file://${ROOT}/lib/gemini.js`);

await loadIndex(path.join(ROOT, 'data/listings.json'));

// Demo page 4, exactly as content/extract.js reads it off the live Zara page.
const raw = {
  url: 'https://www.zara.com/fr/en/relaxed-fit-wool-blend-coat-p08281615.html',
  hostname: 'www.zara.com',
  pathname: '/fr/en/relaxed-fit-wool-blend-coat-p08281615.html',
  title: 'RELAXED FIT WOOL BLEND COAT - Brown | ZARA France',
  name: 'RELAXED FIT WOOL BLEND COAT',
  description:
    'Model height: 188 cm. Relaxed fit coat made of a wool blend. Featuring a notched lapel collar, long sleeves with buttoned cuffs, welt pockets at the hip.',
  crumbs: [],
  price: '89.95',
  looksLikeProduct: true,
  sources: ['og'],
  // what content/extract.js reads out of the title's colour slot
  colourSlot: 'Brown',
};

const product = normaliseProduct(raw);
const hits = rank(product, 10);
const local = decorate(product, hits);
const unit = impactFor(product.category);

const base = {
  status: 'ok',
  tabId: 1,
  product,
  impact: {
    co2Kg: unit.co2Kg, waterL: unit.waterL, ademeLabel: unit.ademeLabel,
    waterSourced: unit.waterSourced, source: IMPACT_SOURCE,
  },
  diagnostics: {
    stage: hits[0].stage,
    stageNote: stageNote(hits[0].stage),
    queryTokens: hits[0].query_tokens,
    colour: product.colour,
    colourConfidence: product.colour_confidence,
    colourFrom: product.colour_from,
    gender: product.gender,
    genderFrom: product.gender_from,
    indexSize: 290,
    indexLoaded: true,
    sources: product.sources,
    brandInCorpus: product.brandInCorpus,
  },
  at: Date.now(),
};

// Stand-ins for a Gemini reply, pushed through the real validator and the real
// ordering so the preview cannot drift from what the extension would accept.
// Deliberately shaped to both DROP and REORDER, because a toggle that only ever
// removes rows does not show what the switch is for.
const PRETEND = [
  { i: 0, type: 'EXACT_MATCH', conf: 0.96, reason: 'Same brown Zara wool coat, barely worn' },
  { i: 4, type: 'EXACT_MATCH', conf: 0.81, reason: 'Identical coat, brown, good condition' },
  { i: 1, type: 'SAME_MODEL_DIFFERENT_COLOUR', conf: 0.74, reason: 'Same coat in camel, one shade lighter' },
  { i: 6, type: 'SAME_MODEL_DIFFERENT_COLOUR', conf: 0.58, reason: 'Same cut in black, heavier wool' },
  { i: 2, type: 'CLOSE_ALTERNATIVE', conf: 0.44, reason: 'Longer overcoat, same brown wool blend' },
  { i: 3, type: 'NOT_RELEVANT', conf: 0.2, reason: 'Different garment entirely' },
  { i: 5, type: 'NOT_RELEVANT', conf: 0.15, reason: 'Wrong silhouette for this coat' },
  { i: 7, type: 'NOT_RELEVANT', conf: 0.1, reason: 'Not a substitute' },
];

const pretend = PRETEND.filter((v) => local[v.i]).map((v) => ({
  id: local[v.i].id,
  match_type: v.type,
  confidence: v.conf,
  reason: v.reason,
}));

const verdicts = orderVerdicts(sanitise(pretend, new Set(local.map((c) => c.id))));
const aiCards = applyVerdicts(local, verdicts);
const delta = describeDelta(local, aiCards);

const payloads = {
  // A page the catalogue does not cover, to look at the empty state.
  empty: {
    status: 'no-category',
    tabId: 1,
    product: { name: 'LEATHER ANKLE BOOTS', brand: 'Zara', category: null, subcategory: null, colour: 'Black', image: null },
    categories: ['Denim', 'Knitwear', 'Outerwear', 'T-Shirts'],
    diagnostics: { stage: 'none', stageNote: 'the page did not map onto a catalogue category', indexSize: 290, sources: ['og'] },
    at: Date.now(),
  },

  // No key: the AI half of the toggle is disabled and says why.
  local: {
    ...base,
    local,
    ai: null,
    delta: null,
    aiState: { state: 'off', reason: 'no API key — add one in the extension options' },
  },

  // Gemini answered: both sets in memory, the toggle switches between them.
  verified: {
    ...base,
    local,
    ai: aiCards,
    delta,
    aiState: { state: 'ok', model: 'gemini-3.6-flash', ms: 912, dropped: pretend.length - verdicts.length },
  },

  // Rate limited mid-demo: AI side disabled, local ranking still shown.
  limited: {
    ...base,
    local,
    ai: null,
    delta: null,
    aiState: { state: 'failed', reason: 'rate limited: Quota exceeded for quota metric generate_requests' },
  },
};

await writeFile(`${ROOT}/tests/fixture.js`, 'globalThis.SL_FIXTURES = ' + JSON.stringify(payloads, null, 2) + ';\n');
console.log(
  `wrote tests/fixture.js — local ${local.length} cards, ai ${aiCards.length} cards, ` +
    `delta "${delta.caption}", plus the empty and rate-limited states`
);
