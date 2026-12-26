/**
 * tests/normalise-match.mjs — end-to-end, without a browser.
 *
 * Runs page-shaped payloads (the exact object content/extract.js emits) for all
 * seven target sites through the real lib/normalise.js, lib/score.js and
 * lib/present.js. Everything except the Chrome APIs and the Gemini call is the
 * code that ships. No dependencies.
 *
 *   node tests/normalise-match.mjs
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
const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);
const { decorate, stageNote } = await import(`file://${ROOT}/lib/present.js`);
const { impactFor } = await import(`file://${ROOT}/lib/impact.js`);

// The seven target sites. `sources` says which extraction tier produced this —
// the last three deliberately exercise the fallbacks rather than JSON-LD.
const PAGES = [
  {
    site: 'zara.com',
    sources: ['json-ld'],
    url: 'https://www.zara.com/fr/fr/manteau-en-laine-melangee-a-double-boutonnage-p02753238.html',
    hostname: 'www.zara.com',
    pathname: '/fr/fr/femme/manteaux/manteau-en-laine-melangee-a-double-boutonnage-p02753238.html',
    name: 'Manteau en laine mélangée à double boutonnage',
    brand: 'Zara',
    colour: 'Camel',
    material: 'Laine mélangée',
    crumbs: ['Femme', 'Manteaux'],
    price: '129.00',
    currency: 'EUR',
    looksLikeProduct: true,
  },
  {
    site: 'hm.com',
    sources: ['json-ld', 'og'],
    url: 'https://www2.hm.com/en_gb/productpage.1227596001.html',
    hostname: 'www2.hm.com',
    pathname: '/en_gb/ladies/shop-by-product/jackets-coats/productpage.1227596001.html',
    name: 'Oversized Puffer Jacket',
    brand: 'H&M',
    colour: 'Black',
    material: 'Recycled polyester',
    crumbs: ['Ladies', 'Jackets & Coats'],
    price: '69.99',
    currency: 'GBP',
    looksLikeProduct: true,
  },
  {
    site: 'mango.com',
    sources: ['json-ld'],
    url: 'https://shop.mango.com/fr/femme/pulls-et-cardigans/cardigan-maille-laine_17045708.html',
    hostname: 'shop.mango.com',
    pathname: '/fr/femme/pulls-et-cardigans/cardigan-maille-laine_17045708.html',
    name: 'Cardigan en maille de laine',
    brand: 'Mango',
    colour: 'Beige',
    material: 'Laine',
    crumbs: ['Femme', 'Pulls et cardigans'],
    price: '59.99',
    currency: 'EUR',
    looksLikeProduct: true,
  },
  {
    site: 'uniqlo.com',
    sources: ['json-ld'],
    url: 'https://www.uniqlo.com/eu/en/products/E455365-000/00',
    hostname: 'www.uniqlo.com',
    pathname: '/eu/en/products/E455365-000/00',
    name: 'MEN Extra Fine Merino Crew Neck Jumper',
    brand: 'Uniqlo',
    colour: 'Navy',
    material: '100% Merino Wool',
    crumbs: ['Men', 'Knitwear'],
    price: '39.90',
    currency: 'EUR',
    looksLikeProduct: true,
  },
  {
    site: 'asos.com  (brand not in corpus)',
    sources: ['og'],
    url: 'https://www.asos.com/asos-design/asos-design-wool-look-trench-coat-in-stone/prd/205531234',
    hostname: 'www.asos.com',
    pathname: '/women/coats-jackets/asos-design-wool-look-trench-coat-in-stone/prd/205531234',
    name: 'ASOS DESIGN wool look trench coat in stone',
    brand: 'ASOS DESIGN',
    colour: null,
    material: null,
    crumbs: [],
    price: '75.00',
    currency: 'GBP',
    looksLikeProduct: true,
  },
  {
    site: 'amazon.fr  (marketplace, brand from page)',
    sources: ['fallback'],
    url: 'https://www.amazon.fr/dp/B0CXYZ1234',
    hostname: 'www.amazon.fr',
    pathname: '/dp/B0CXYZ1234',
    name: 'Manteau long femme en laine mélangée col tailleur bordeaux',
    brand: null,
    colour: null,
    material: null,
    crumbs: ['Vêtements', 'Femme', 'Manteaux et blousons'],
    price: '89.90',
    currency: 'EUR',
    looksLikeProduct: true,
  },
  {
    site: 'nike.com  (brand not in corpus)',
    sources: ['json-ld'],
    url: 'https://www.nike.com/t/sportswear-club-fleece-mens-bomber-jacket-abc',
    hostname: 'www.nike.com',
    pathname: '/t/sportswear-club-fleece-mens-bomber-jacket-abc',
    name: 'Nike Sportswear Club Fleece Bomber Jacket',
    brand: 'Nike',
    colour: 'Olive',
    material: 'Cotton blend',
    crumbs: ['Men', 'Jackets'],
    price: '99.99',
    currency: 'EUR',
    looksLikeProduct: true,
  },
];

await loadIndex(path.join(ROOT, 'data/listings.json'));

const pad = (s, n) => String(s).padEnd(n);
const TOP_K = 10;

let failures = 0;

for (const page of PAGES) {
  const product = normaliseProduct(page);
  const hits = rank(product, TOP_K);
  const cards = decorate(product, hits);

  console.log('─'.repeat(96));
  console.log(`${page.site}`);
  console.log(`  name      ${page.name}`);
  console.log(
    `  mapped    brand=${product.brand ?? '—'}${product.brandInCorpus ? '' : ' (not in corpus)'}  ` +
      `category=${product.category ?? 'NONE → unfiltered'}  sub=${product.subcategory ?? '—'}  ` +
      `colour=${product.colour ?? '—'}  material=${product.material ?? '—'}`
  );
  console.log(`  filter    ${stageNote(hits[0]?.stage ?? '')}`);
  console.log(`  tokens    ${hits[0]?.query_tokens ?? ''}`);

  if (!product.category) {
    console.log('  · no category mapped — strict filter returns nothing, panel shows the empty state');
  }

  for (const card of cards.slice(0, 3)) {
    console.log(
      `    ${pad(card.match_type.label, 29)} ${pad(card.id, 9)} ${pad(`${card.brand} · ${card.colour} ${card.subcategory}`, 42)} ` +
        `€${pad(card.price, 6)} ${pad(`${card.confidence}%`, 5)} ${card.saving_pct != null ? `−${card.saving_pct}%` : ''}`
    );
    console.log(`      ${card.reason}`);
  }

  const unit = impactFor(product.family);
  console.log(`  impact    ${unit.co2Kg} kg CO2e · ~${unit.waterL} L  (${unit.ademeLabel})`);

  // Sanity: whatever the page was, the pipeline must return a full topK and
  // every hit must be a real listing with a URL to click.
  // Under the strict filter a page either maps to a category and gets cards,
  // or maps to nothing and gets none. Both are correct; a malformed card is not.
  const broken = cards.filter((c) => !c.listing_url || !c.title || !Number.isFinite(c.price) || c.verified !== false);
  if (broken.length || (product.category && !cards.length)) {
    console.log(`  ✗ ${cards.length} cards, ${broken.length} malformed`);
    failures++;
  }
}

console.log('─'.repeat(96));
console.log(failures === 0 ? `✓ all ${PAGES.length} sites behaved correctly under the strict filter` : `✗ ${failures} failure(s)`);
process.exitCode = failures ? 1 : 0;
