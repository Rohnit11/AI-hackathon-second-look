/**
 * tests/demo-pages.mjs — the rehearsal sheet.
 *
 * Every payload below is what content/extract.js produces on the real page:
 * the fields were read off the live sites, not invented. Running this prints
 * the expected top result and match type for each of the eight demo pages, and
 * fails if a page stops mapping to a category or its top result changes type.
 *
 *   node tests/demo-pages.mjs          # the table
 *   node tests/demo-pages.mjs --full   # plus the top 3 for each page
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FULL = process.argv.includes('--full');

globalThis.fetch = async (u) => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(await readFile(String(u), 'utf8')),
});

const { loadIndex, rank, catalogueCategories } = await import(`file://${ROOT}/lib/score.js`);
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate, stageNote } = await import(`file://${ROOT}/lib/present.js`);
const { impactFor } = await import(`file://${ROOT}/lib/impact.js`);
const { PAGES, OFF_CATALOGUE, asExtracted } = await import(`file://${ROOT}/tests/demo-pages.data.mjs`);

await loadIndex(path.join(ROOT, 'data/listings.json'));

const pad = (s, n) => String(s).padEnd(n).slice(0, n);
let failures = 0;
const table = [];

for (const page of PAGES) {
  const product = normaliseProduct(asExtracted(page));
  const hits = rank(product, 10);
  const cards = decorate(product, hits);
  const top = cards[0];

  const ok =
    product.category === page.expect.category &&
    top?.id === page.expect.id &&
    top?.match_type.label === page.expect.type;
  if (!ok) failures++;

  table.push({
    n: page.n,
    label: page.label,
    url: page.url,
    category: product.category ?? '(none)',
    sub: product.subcategory ?? '—',
    colour: product.colour ?? '—',
    colourConf: product.colour_confidence ?? 'unknown',
    colourFrom: product.colour_from ?? '—',
    gender: product.gender ?? 'unknown',
    genderFrom: product.gender_from ?? '—',
    material: product.material ?? '—',
    top: top ? `${top.id} — ${top.brand} ${top.colour} ${top.subcategory}` : '(none)',
    type: top?.match_type.label ?? '—',
    conf: top?.confidence ?? 0,
    price: top?.price,
    saving: top?.saving_pct,
    market: top?.marketplace,
    ok,
    impact: impactFor(product.category),
    cards,
  });
}

for (const r of table) {
  console.log('─'.repeat(104));
  console.log(`${r.ok ? '✓' : '✗'} ${r.n}. ${r.label}`);
  console.log(`    ${r.url}`);
  console.log(`    detected   ${r.category} · ${r.sub} · ${r.colour} · ${r.material}`);
  console.log(`    gender     ${r.gender}${r.gender !== 'unknown' ? `  (${r.genderFrom})` : '  (no source fired)'}`);
  console.log(`    colour     ${r.colour}  confidence ${r.colourConf}  (${r.colourFrom})`);
  console.log(`    top result ${r.top}`);
  console.log(`    match type ${r.type}   confidence ${r.conf}%   €${r.price} on ${r.market}${r.saving != null ? `  (−${r.saving}%)` : ''}`);
  console.log(`    footer     ${r.impact.co2Kg} kg CO₂e · ~${r.impact.waterL} L   (ADEME: ${r.impact.ademeLabel})`);
  if (FULL) {
    for (const c of r.cards.slice(1, 3)) {
      console.log(`      then     ${pad(c.match_type.label, 28)} ${c.id} ${c.brand} ${c.colour} ${c.subcategory}  ${c.confidence}%`);
    }
  }
}

// Gender resolution summary — which pages have the signal at all.
console.log('─'.repeat(104));
console.log('GENDER RESOLUTION');
for (const r of table) {
  console.log(`  ${String(r.n).padStart(2)}. ${pad(r.label, 52)} ${pad(r.gender, 9)} ${r.gender === 'unknown' ? '' : r.genderFrom}`);
}
const resolved = table.filter((r) => r.gender !== 'unknown').length;
console.log(`  ${resolved}/${table.length} resolve, ${table.length - resolved} stay unknown`);

console.log('─'.repeat(104));
console.log('COLOUR CONFIDENCE');
for (const r of table) {
  console.log(`  ${String(r.n).padStart(2)}. ${pad(r.label, 52)} ${pad(r.colour, 16)} ${pad(r.colourConf, 8)} ${r.colourFrom}`);
}

// The strict filter.
console.log('─'.repeat(104));
const offProduct = normaliseProduct(asExtracted(OFF_CATALOGUE));
const offHits = rank(offProduct, 10);
const strictOk = offHits.length === 0;
if (!strictOk) failures++;
console.log(`${strictOk ? '✓' : '✗'} strict filter — ${OFF_CATALOGUE.label}`);
console.log(`    detected   category ${offProduct.category ?? '(none)'}`);
console.log(`    results    ${offHits.length} (must be 0)`);
console.log(`    panel says "No second-hand match in this category yet" + covers ${catalogueCategories().join(', ')}`);

// Every card must link somewhere real and show a bundled image.
console.log('─'.repeat(104));
const allCards = table.flatMap((r) => r.cards);
const badLink = allCards.filter((c) => !/^https:\/\/(www\.)?(vinted|ebay|leboncoin|vestiairecollective|label-emmaus)\./.test(c.listing_url ?? ''));
const badImg = allCards.filter((c) => !/^\/images\/[a-z0-9-]+\.svg$/.test(c.image_url ?? ''));
if (badLink.length || badImg.length) failures++;
console.log(`${badLink.length ? '✗' : '✓'} ${allCards.length} cards, ${badLink.length} with a non-marketplace link`);
console.log(`${badImg.length ? '✗' : '✓'} ${allCards.length} cards, ${badImg.length} not pointing at a bundled tile`);

console.log('═'.repeat(104));
console.log(failures === 0 ? '✓ all demo pages behave as expected' : `✗ ${failures} problem(s)`);
process.exitCode = failures ? 1 : 0;
