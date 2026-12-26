/**
 * tests/ab-demo.mjs — which demo page shows the biggest Local vs AI difference.
 *
 * Two modes:
 *
 *   node tests/ab-demo.mjs
 *     No key. Reports AI HEADROOM — how much material each page gives the model
 *     to work with. This is a PREDICTION, not an observation, and it is labelled
 *     as one wherever it prints.
 *
 *   GEMINI_API_KEY=... node tests/ab-demo.mjs
 *     Calls Gemini once per page and reports the REAL delta: how many rows it
 *     dropped, how many it reordered, and what the panel's caption would say.
 *     Costs eight calls against your quota.
 *
 * Optional: GEMINI_MODEL=... to override the model.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
globalThis.fetch = globalThis.fetch ?? (() => { throw new Error('no fetch'); });

const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) =>
  String(u).startsWith('http')
    ? realFetch(u, init)
    : { ok: true, status: 200, json: async () => JSON.parse(await readFile(String(u), 'utf8')) };

const { loadIndex, rank } = await import(`file://${ROOT}/lib/score.js`);
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate, applyVerdicts, describeDelta } = await import(`file://${ROOT}/lib/present.js`);
const { verify, orderVerdicts } = await import(`file://${ROOT}/lib/gemini.js`);
const { PAGES, asExtracted } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);

await loadIndex(path.join(ROOT, 'data/listings.json'));

const KEY = process.env.GEMINI_API_KEY ?? '';
const MODEL = process.env.GEMINI_MODEL ?? 'gemini-3.6-flash';

/**
 * Rows the local ranker surfaced on structured signals alone — brand, colour,
 * material — with almost nothing in the title tying them to the query. They are
 * the filler a shopper would call irrelevant, and therefore the rows most
 * likely to be dropped. Counting them is the best proxy available without a key.
 */
const FILLER_TOKENS = 0.1;

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
const rows = [];

for (const page of PAGES) {
  const product = normaliseProduct(asExtracted(page));
  const local = decorate(product, rank(product, 10));

  const filler = local.filter((c) => c.signals.tokens < FILLER_TOKENS).length;
  const offModel = local.filter(
    (c) => String(c.subcategory).toLowerCase() !== String(product.subcategory ?? '').toLowerCase()
  ).length;
  const offBrand = local.filter(
    (c) => String(c.brand).toLowerCase() !== String(product.brand ?? '').toLowerCase()
  ).length;

  const row = { page, product, local, filler, offModel, offBrand, headroom: filler * 2 + offModel };

  if (KEY) {
    const result = await verify({ product, listings: local, apiKey: KEY, model: MODEL, timeoutMs: 20000 });
    if (result.ok) {
      const ai = applyVerdicts(local, orderVerdicts(result.verdicts));
      row.ai = ai;
      row.delta = describeDelta(local, ai);
    } else {
      row.aiError = result.reason;
    }
    // Stay inside the free tier while walking eight pages.
    await new Promise((r) => setTimeout(r, 4000));
  }

  rows.push(row);
}

console.log(`\n${KEY ? 'MEASURED against ' + MODEL : 'PREDICTED — no GEMINI_API_KEY set, this is headroom, not an observed result'}\n`);

if (KEY) {
  console.log(`  ${pad('page', 50)} ${pad('local', 6)} ${pad('AI', 4)} ${pad('dropped', 8)} ${pad('moved', 6)} caption`);
  for (const r of rows) {
    if (r.aiError) {
      console.log(`  ${pad(r.page.label, 50)} ${pad(r.local.length, 6)} —    AI failed: ${r.aiError}`);
      continue;
    }
    console.log(
      `  ${pad(r.page.label, 50)} ${pad(r.local.length, 6)} ${pad(r.ai.length, 4)} ` +
        `${pad(r.delta.removed, 8)} ${pad(r.delta.reordered, 6)} ${r.delta.caption}`
    );
  }
  const ranked = rows.filter((r) => r.delta).sort((a, b) => b.delta.removed + b.delta.reordered - (a.delta.removed + a.delta.reordered));
  console.log(`\n  BIGGEST DIFFERENCE: ${ranked[0]?.page.label}`);
  console.log(`    ${ranked[0]?.delta.caption}`);
  console.log(`    ${ranked[0]?.page.url}`);
} else {
  console.log(`  ${pad('page', 50)} ${pad('filler', 7)} ${pad('off-model', 10)} ${pad('off-brand', 10)} headroom`);
  for (const r of [...rows].sort((a, b) => b.headroom - a.headroom)) {
    console.log(
      `  ${pad(r.page.label, 50)} ${pad(`${r.filler}/10`, 7)} ${pad(`${r.offModel}/10`, 10)} ${pad(`${r.offBrand}/10`, 10)} ${r.headroom}`
    );
  }
  const top = [...rows].sort((a, b) => b.headroom - a.headroom)[0];
  console.log(`\n  MOST HEADROOM: ${top.page.label}`);
  console.log(`    ${top.filler} of 10 local results are filler (token overlap < ${FILLER_TOKENS}),`);
  console.log(`    ${top.offModel} of 10 are a different garment type than the page.`);
  console.log(`    ${top.page.url}`);
  console.log(`\n  Run again with GEMINI_API_KEY set to replace this prediction with the real delta.`);
}

console.log('');
