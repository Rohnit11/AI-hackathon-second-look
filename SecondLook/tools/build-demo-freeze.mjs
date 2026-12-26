/**
 * tools/build-demo-freeze.mjs — freezes the eight demo pages for Demo mode.
 *
 *   node tools/build-demo-freeze.mjs                      # synthesised AI side
 *   GEMINI_API_KEY=... node tools/build-demo-freeze.mjs   # RECORDED AI side
 *
 * Writes data/demo-freeze.json: for every demo page, the exact payload the
 * service worker would have pushed to the panel, with BOTH sides of the
 * Local/AI toggle already in it. In Demo mode background.js serves that file
 * and never ranks, never calls Gemini, never touches the network.
 *
 * THE AI SIDE, and why the provenance stamp matters.
 *
 * With a key this records what the model actually said, one call per page,
 * spaced to stay inside the free tier. Without one it SYNTHESISES the verdicts
 * from the structured fields — same garment and same colour is an EXACT_MATCH,
 * same garment and a different colour is SAME_MODEL_DIFFERENT_COLOUR, a
 * different garment is a CLOSE_ALTERNATIVE, and rows with almost no token
 * overlap are dropped as NOT_RELEVANT, which is the judgement the model makes
 * on these pages anyway.
 *
 * The two are NOT the same thing and the file says which it holds. `aiSource`
 * is "recorded" or "synthesised", the panel banner repeats it, and the settings
 * page repeats it again. Standing in front of judges saying "here is what the
 * model returned" while showing a deterministic stand-in would be a lie, and
 * the only way to stop that happening by accident is to make it impossible to
 * miss on screen. Record it with a key before the pitch if you can.
 */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) =>
  String(u).startsWith('http')
    ? realFetch(u, init)
    : { ok: true, status: 200, json: async () => JSON.parse(await readFile(String(u), 'utf8')) };

const { loadIndex, rank, indexSize } = await import(`file://${ROOT}/lib/score.js`);
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate, applyVerdicts, stageNote, describeDelta } = await import(`file://${ROOT}/lib/present.js`);
const { impactFor, IMPACT_SOURCE } = await import(`file://${ROOT}/lib/impact.js`);
const { verify, orderVerdicts } = await import(`file://${ROOT}/lib/gemini.js`);
const { PAGES, asExtracted } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);

await loadIndex(path.join(ROOT, 'data/listings.json'));
const corpusSize = indexSize();

const { loadKey, describeKey } = await import(`file://${ROOT}/tools/local-key.mjs`);
const keyInfo = await loadKey();
const KEY = keyInfo.key;
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.6-flash';
const TOP_K = 10;

// ---------------------------------------------------------------------------
// The synthesised stand-in
// ---------------------------------------------------------------------------

/** Below this the row shares almost no words with the query — the AI pass drops these. */
const NOT_RELEVANT_TOKENS = 0.06;

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

function synthesise(product, cards) {
  return cards.map((card) => {
    const sameGarment = same(card.subcategory, product.subcategory);
    const sameColour = same(card.colour, product.colour);

    let match_type = 'CLOSE_ALTERNATIVE';
    if (sameGarment && sameColour) match_type = 'EXACT_MATCH';
    else if (sameGarment) match_type = 'SAME_MODEL_DIFFERENT_COLOUR';
    if ((card.signals?.tokens ?? 0) < NOT_RELEVANT_TOKENS && !sameGarment) match_type = 'NOT_RELEVANT';

    // Confidence tracks the evidence, so the bars are not all identical.
    const confidence = Math.min(
      0.97,
      0.45 + (sameGarment ? 0.25 : 0) + (sameColour ? 0.15 : 0) + (card.signals?.brand ? 0.08 : 0) + Math.min(0.12, (card.signals?.tokens ?? 0))
    );

    const colourPhrase = sameColour ? `same ${String(card.colour).toLowerCase()}` : `${String(card.colour).toLowerCase()} instead`;
    const reason = sameGarment
      ? `Same ${String(card.subcategory).toLowerCase()}, ${colourPhrase}, ${card.condition}`
      : `${card.subcategory} by ${card.brand}, ${colourPhrase}`;

    return { id: card.id, match_type, confidence: Number(confidence.toFixed(2)), reason: reason.split(/\s+/).slice(0, 12).join(' ') };
  });
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Recording, with the free tier taken seriously
// ---------------------------------------------------------------------------

/**
 * Seconds between calls.
 *
 * This was 5s, which is 9 calls in 45 seconds. On a 5 rpm key that is nearly
 * double the quota, and the API said so: the stage page came back 429 with
 * "limit: 5". 15s is 4 calls a minute, one under the floor of the documented
 * 5-15 rpm range, which is the only rate that is safe on the worst case.
 */
const GAP_MS = Number(process.env.SL_GAP_MS ?? 15000);

/** Transient. Everything else — 400, 403, 404 — will not fix itself by waiting. */
const RETRYABLE = new Set([429, 503]);
const BACKOFF_MS = [20000, 45000, 75000];
const MAX_ATTEMPTS = BACKOFF_MS.length + 1;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (ms) => `${Math.round(ms / 1000)}s`;

/**
 * One page, with backoff.
 *
 * The old loop treated the FIRST failure as final and dropped straight to the
 * synthesised stand-in, so a single 429 in a run of nine quietly cost a page
 * its recording — and the page it cost was the one the pitch is built on.
 */
async function record(product, local, label) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const result = await verify({ product, listings: local, apiKey: KEY, model: MODEL, timeoutMs: 30000 });
    if (result.ok) return { verdicts: orderVerdicts(result.verdicts), attempts: attempt };

    const transient = RETRYABLE.has(result.status) || /rate limit|overloaded|unavailable/i.test(result.reason ?? '');
    if (!transient || attempt === MAX_ATTEMPTS) {
      return { verdicts: null, reason: result.reason, attempts: attempt };
    }
    const wait = BACKOFF_MS[attempt - 1];
    console.log(`      attempt ${attempt} failed (HTTP ${result.status ?? '—'}), waiting ${secs(wait)}…`);
    await sleep(wait);
  }
  return { verdicts: null, reason: 'exhausted', attempts: MAX_ATTEMPTS };
}

// ---------------------------------------------------------------------------
// Resume: keep what is already recorded
// ---------------------------------------------------------------------------

const FREEZE_PATH = path.join(ROOT, 'data/demo-freeze.json');
const REBUILD_ALL = process.argv.includes('--all');

const previous = new Map();
if (!REBUILD_ALL) {
  try {
    const prior = JSON.parse(await readFile(FREEZE_PATH, 'utf8'));
    for (const e of prior.entries ?? []) previous.set(e.label, e);
  } catch {
    // No usable previous file. Everything gets recorded.
  }
}

const entries = [];
let recorded = 0;
let synthesised = 0;
let reused = 0;
let calls = 0;
const failures = [];

const toRecord = PAGES.filter(
  (pg) => REBUILD_ALL || previous.get(pg.label)?.payload?.aiState?.aiSource !== 'recorded'
);
if (KEY) {
  console.log(
    `${toRecord.length} of ${PAGES.length} pages need recording` +
      `${previous.size && !REBUILD_ALL ? `, ${PAGES.length - toRecord.length} already recorded and left alone` : ''}` +
      ` — ${GAP_MS / 1000}s apart, up to ${MAX_ATTEMPTS} attempts each\n`
  );
}

let index = 0;
for (const page of PAGES) {
  const prior = REBUILD_ALL ? null : previous.get(page.label);

  // Already recorded. Keep it exactly as it is — re-recording a good page is
  // quota spent to change nothing.
  if (prior?.payload?.aiState?.aiSource === 'recorded') {
    entries.push({ ...prior, isDefaultForPath: false });
    recorded++;
    reused++;
    console.log(`  ·  ${String(page.label).slice(0, 46).padEnd(48)} kept (already recorded)`);
    continue;
  }

  const raw = asExtracted(page);
  const product = normaliseProduct(raw);
  const hits = rank(product, TOP_K);
  const local = decorate(product, hits);
  const unit = impactFor(product.category);

  let verdicts = null;
  let aiSource = 'synthesised';

  if (KEY) {
    if (index++ > 0) await sleep(GAP_MS);
    process.stdout.write(`  →  ${String(page.label).slice(0, 46).padEnd(48)} recording… `);
    const attemptResult = await record(product, local, page.label);
    calls += attemptResult.attempts;
    if (attemptResult.verdicts) {
      verdicts = attemptResult.verdicts;
      aiSource = 'recorded';
      recorded++;
      console.log(`ok (${attemptResult.attempts} attempt${attemptResult.attempts === 1 ? '' : 's'})`);
    } else {
      failures.push(`${page.label}: ${attemptResult.reason}`);
      console.log(`FAILED after ${attemptResult.attempts} attempts`);
    }
  }

  if (!verdicts) {
    verdicts = orderVerdicts(synthesise(product, local));
    synthesised++;
  }

  const ai = applyVerdicts(local, verdicts);

  entries.push({
    label: page.label,
    // Matched on pathname; `colour` disambiguates the two Zara flare-jeans
    // colourways, which share one path and differ only by swatch.
    match: { hostname: page.hostname, pathname: page.pathname, colour: product.colour },
    isDefaultForPath: false, // set below
    payload: {
      status: 'ok',
      product,
      impact: {
        co2Kg: unit.co2Kg,
        waterL: unit.waterL,
        ademeLabel: unit.ademeLabel,
        waterSourced: unit.waterSourced,
        source: IMPACT_SOURCE,
      },
      diagnostics: {
        stage: hits[0]?.stage ?? null,
        stageNote: stageNote(hits[0]?.stage ?? ''),
        queryTokens: hits[0]?.query_tokens ?? null,
        colour: product.colour,
        colourConfidence: product.colour_confidence,
        colourFrom: product.colour_from,
        gender: product.gender,
        genderFrom: product.gender_from,
        indexSize: corpusSize,
        indexLoaded: true,
        sources: product.sources,
        brandInCorpus: product.brandInCorpus,
      },
      local,
      ai: ai.length ? ai : null,
      delta: ai.length ? describeDelta(local, ai) : null,
      aiState: ai.length
        ? { state: 'ok', model: aiSource === 'recorded' ? MODEL : 'frozen', ms: 0, dropped: local.length - ai.length, frozen: true, aiSource }
        : { state: 'failed', reason: 'the frozen AI pass kept nothing', frozen: true, aiSource },
    },
  });
}

// The first entry for any path is what an un-disambiguated visit gets.
const seenPaths = new Set();
for (const e of entries) {
  if (seenPaths.has(e.match.pathname)) continue;
  seenPaths.add(e.match.pathname);
  e.isDefaultForPath = true;
}

const freeze = {
  builtAt: new Date().toISOString(),
  aiSource: recorded && !synthesised ? 'recorded' : synthesised && !recorded ? 'synthesised' : 'mixed',
  model: KEY ? MODEL : null,
  recorded,
  synthesised,
  entries,
};

await writeFile(path.join(ROOT, 'data/demo-freeze.json'), JSON.stringify(freeze, null, 1) + '\n');

console.log(`wrote data/demo-freeze.json — ${entries.length} pages`);
console.log(`  key:     ${describeKey(keyInfo)}${keyInfo.note ? ` (${keyInfo.note})` : ''}`);
console.log(`  AI side: ${freeze.aiSource}  (${recorded} recorded, ${synthesised} synthesised)`);
if (reused) console.log(`  reused:  ${reused} already-recorded page(s) left untouched`);
if (calls) console.log(`  spent:   ${calls} API call(s) this run`);
for (const e of entries) {
  const d = e.payload.delta;
  console.log(
    `  ${String(e.label).slice(0, 46).padEnd(48)} local ${String(e.payload.local.length).padStart(2)}  ai ${String(e.payload.ai?.length ?? 0).padStart(2)}  ${d ? d.caption : '—'}`
  );
}
if (failures.length) {
  console.log('\n  Gemini declined on these even after retrying, so they fell back to the stand-in:');
  for (const f of failures) console.log(`    ${f}`);
  console.log('\n  Re-run to retry ONLY these — the recorded pages are kept:');
  console.log('    node tools/build-demo-freeze.mjs');
}
if (!KEY) {
  console.log('\n  No key found, so the AI side is SYNTHESISED, not a recording.');
  console.log('  The panel and the settings page both say so.');
  console.log('\n  To record it instead, put the key in config.local.js:');
  console.log('      GEMINI_API_KEY: \'AIza…\',');
  console.log('  then re-run   node tools/build-demo-freeze.mjs');
  console.log('  (config.local.js is gitignored, so the key stays on this machine.)');
}
