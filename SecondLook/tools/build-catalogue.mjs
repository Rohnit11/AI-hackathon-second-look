/**
 * tools/build-catalogue.mjs — rebuilds data/listings.json and images/.
 *
 * Run from the SecondLook folder:  node tools/build-catalogue.mjs
 *
 * Three jobs:
 *
 *   1. Merges the 40 hand-written demo listings (tools/demo-listings.json) with
 *      the 250 seeded rows from resale-data/, re-mapping the seeded rows'
 *      gendered categories onto the flat ones the extension now uses. Those 250
 *      stay in as background noise: the demo rows have to beat them on merit,
 *      not by being the only thing in the file.
 *
 *   2. Rewrites every listing_url to a real marketplace SEARCH url. Seeded rows
 *      pointed at invented item ids that 404. A search url cannot go stale:
 *      brand plus garment, no colour, because narrow queries return nothing.
 *
 *   3. Generates one SVG tile per listing into images/ and points image_url at
 *      it. Nothing fetches picsum.photos any more, so the panel fills with the
 *      wifi off.
 */

import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEED = path.resolve(ROOT, '..', 'listings.json');

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

/**
 * The seeded corpus splits by gender; the extension no longer can. Zara and
 * Mango product pages carry no reliable gender signal at all — no JSON-LD, no
 * gender in the URL path, nothing in og: — so a gendered category would mean
 * either guessing (and with a strict filter, a wrong guess returns the half of
 * the catalogue that cannot contain the answer) or returning nothing. Flat
 * categories it is.
 */
const CATEGORY_MAP = {
  "Men's Knitwear": 'Knitwear',
  "Women's Knitwear": 'Knitwear',
  "Men's Outerwear": 'Outerwear',
  "Women's Outerwear": 'Outerwear',
};

/**
 * Gender left the category but not the data. The seeded rows still know which
 * they were, and lib/score.js uses it as a penalty on mismatch rather than a
 * filter — so it can sharpen a ranking without ever removing the right answer
 * the way the old gendered categories did.
 */
const GENDER_MAP = {
  "Men's Knitwear": "Men's",
  "Men's Outerwear": "Men's",
  "Women's Knitwear": "Women's",
  "Women's Outerwear": "Women's",
};

// ---------------------------------------------------------------------------
// Search URLs
// ---------------------------------------------------------------------------

const strip = (s) =>
  String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** French garment words, for the marketplaces whose stock is French. */
const FR_TERM = {
  'Flare Jeans': 'jean flare',
  'Regular Jeans': 'jean',
  'Straight Jeans': 'jean droit',
  'Slim Jeans': 'jean slim',
  'Wide Leg Jeans': 'jean large',
  'Wool Coat': 'manteau laine',
  'Wool Overcoat': 'manteau long laine',
  'Trench Coat': 'trench',
  'Puffer Jacket': 'doudoune',
  'Quilted Jacket': 'veste matelassee',
  Parka: 'parka',
  'Bomber Jacket': 'blouson bomber',
  'Biker Jacket': 'perfecto',
  'Field Jacket': 'veste militaire',
  'Shearling Jacket': 'veste peau lainee',
  'Faux Fur Coat': 'manteau fausse fourrure',
  Overshirt: 'surchemise',
  Blazer: 'blazer',
  Cape: 'cape',
  Gilet: 'gilet sans manches',
  'Quarter Zip Jumper': 'pull col zippe',
  'Half Zip Jumper': 'pull col zippe',
  'Crew Neck Jumper': 'pull col rond',
  'V-Neck Jumper': 'pull col v',
  'Roll Neck Jumper': 'pull col roule',
  Turtleneck: 'pull col roule',
  'Mock Neck Jumper': 'pull col montant',
  'Cable Knit Jumper': 'pull torsade',
  Cardigan: 'gilet maille',
  'Wrap Cardigan': 'gilet cache coeur',
  'Knitted Vest': 'debardeur maille',
  'Knitted Polo': 'polo maille',
  'Knitted Dress': 'robe pull',
  'Crew Neck T-Shirt': 't-shirt',
  'Relaxed Fit T-Shirt': 't-shirt oversize',
  'Oversized T-Shirt': 't-shirt oversize',
  'Polo Shirt': 'polo',
};

/**
 * Brand plus garment, nothing else. Adding the colour makes the query precise
 * and the result page empty, which is the one outcome worth avoiding — a card
 * must always land somewhere with listings on it.
 */
const SEARCH_URL = {
  Vinted: (b, fr) => `https://www.vinted.fr/catalog?search_text=${encodeURIComponent(`${b} ${fr}`)}`,
  Leboncoin: (b, fr) => `https://www.leboncoin.fr/recherche?text=${encodeURIComponent(`${b} ${fr}`)}`,
  'Emmaüs': (b, fr) => `https://www.label-emmaus.co/fr/catalogue/?q=${encodeURIComponent(`${b} ${fr}`)}`,
  eBay: (b, fr, en) => `https://www.ebay.fr/sch/i.html?_nkw=${encodeURIComponent(`${b} ${en}`)}`,
  'Vestiaire Collective': (b, fr, en) =>
    `https://www.vestiairecollective.com/search/?q=${encodeURIComponent(`${b} ${en}`)}`,
};

function searchUrl(listing) {
  const brand = strip(listing.brand).replace(/[^a-z0-9& ]/g, '');
  const fr = FR_TERM[listing.subcategory] ?? strip(listing.subcategory);
  const en = strip(listing.subcategory);
  const build = SEARCH_URL[listing.marketplace] ?? SEARCH_URL.Vinted;
  return build(brand, fr, en);
}

// ---------------------------------------------------------------------------
// Image tiles
// ---------------------------------------------------------------------------

const HEX = {
  Ecru: '#e8e0d0', Navy: '#1f2a44', 'Grey Marl': '#9aa0a6', Burgundy: '#6e1f2e',
  Camel: '#b78b5a', 'Off White': '#f3f0ea', Black: '#16181c', 'Dusty Pink': '#d9a9a6',
  Stone: '#c8bfae', Khaki: '#6f7350', Charcoal: '#3a3f46', Sage: '#a3b29a',
  Cream: '#f0e7d6', Beige: '#d8c7ac', Mustard: '#c9932b', 'Chocolate Brown': '#4a3428',
  Taupe: '#8c8175', 'Ice Blue': '#bbd2e3', Rust: '#a6502a', 'Forest Green': '#2c4a35',
  Oatmeal: '#dcd3c0',
  // added for the demo pages
  'Mid Blue': '#4a6fa5', Indigo: '#2e3a5c', 'Light Wash': '#a8c0dc',
  'Washed Black': '#3b3b3e', White: '#ffffff',
};
const FALLBACK_HEX = '#b9bec6';

/** Relative luminance, so the text stays readable on both ends of the palette. */
function textOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const srgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const L = 0.2126 * srgb[0] + 0.7152 * srgb[1] + 0.0722 * srgb[2];
  return L > 0.45 ? { fg: '#16181c', dim: '#5b6167' } : { fg: '#ffffff', dim: '#d6dade' };
}

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Greedy wrap so a long subcategory does not run off the tile. */
function wrap(text, perLine) {
  const words = String(text).split(' ');
  const lines = [];
  let line = '';
  for (const w of words) {
    if (!line) line = w;
    else if ((line + ' ' + w).length <= perLine) line += ' ' + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

function tile(listing) {
  const hex = HEX[listing.colour] ?? FALLBACK_HEX;
  const { fg, dim } = textOn(hex);
  const lines = wrap(listing.subcategory, 14);
  const body = lines
    .map((l, i) => `<text x="12" y="${150 + i * 15}" class="t">${esc(l.toUpperCase())}</text>`)
    .join('');

  // A hairline keeps White and Off White tiles from dissolving into the card.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 156 208" width="156" height="208" role="img" aria-label="${esc(`${listing.brand} ${listing.subcategory}, ${listing.colour}`)}">
<style>.b{font:600 9px system-ui,sans-serif;fill:${dim};letter-spacing:.9px}.t{font:700 12px system-ui,sans-serif;fill:${fg};letter-spacing:.3px}.c{font:400 8px system-ui,sans-serif;fill:${dim}}</style>
<rect width="156" height="208" fill="${hex}"/>
<rect x=".5" y=".5" width="155" height="207" fill="none" stroke="${fg}" stroke-opacity=".14"/>
<text x="12" y="24" class="b">${esc(listing.brand.toUpperCase())}</text>
${body}
<text x="12" y="${150 + lines.length * 15 + 4}" class="c">${esc(listing.colour)}</text>
</svg>
`;
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

const demo = JSON.parse(await readFile(path.join(ROOT, 'tools/demo-listings.json'), 'utf8'));
const seeded = JSON.parse(await readFile(SEED, 'utf8'));

const rows = [
  // Demo rows first so a tie in the data file is not decided by the seed order.
  ...demo.map(({ demo: _demo, ...row }) => ({ ...row, demo_for: _demo })),
  ...seeded.map((row) => ({
    ...row,
    gender: GENDER_MAP[row.category] ?? null,
    category: CATEGORY_MAP[row.category] ?? row.category,
  })),
];

const unmapped = rows.filter((r) => !['Denim', 'Knitwear', 'Outerwear', 'T-Shirts'].includes(r.category));
if (unmapped.length) throw new Error(`${unmapped.length} row(s) have a category outside the four: ${[...new Set(unmapped.map((r) => r.category))]}`);

const ids = new Set();
for (const row of rows) {
  if (ids.has(row.id)) throw new Error(`duplicate id ${row.id}`);
  ids.add(row.id);
  row.listing_url = searchUrl(row);
  // Root-relative: from sidepanel/panel.html a bare `images/...` would
  // resolve to /sidepanel/images/... A leading slash resolves to the extension
  // root, and to the server root under tests/panel-preview.html.
  row.image_url = `/images/${row.id}.svg`;
}

await rm(path.join(ROOT, 'images'), { recursive: true, force: true });
await mkdir(path.join(ROOT, 'images'), { recursive: true });
let bytes = 0;
for (const row of rows) {
  const svg = tile(row);
  bytes += Buffer.byteLength(svg);
  await writeFile(path.join(ROOT, 'images', `${row.id}.svg`), svg);
}

await writeFile(path.join(ROOT, 'data/listings.json'), JSON.stringify(rows, null, 0) + '\n');

const byCat = rows.reduce((a, r) => ((a[r.category] = (a[r.category] ?? 0) + 1), a), {});
const byGender = rows.reduce((a, r) => ((a[r.gender ?? 'unknown'] = (a[r.gender ?? 'unknown'] ?? 0) + 1), a), {});
const noPicsum = rows.every((r) => !/picsum/.test(r.image_url));
const allSearch = rows.every((r) => /[?&](search_text|_nkw|q|text)=/.test(r.listing_url));

console.log(`listings   ${rows.length}  (${demo.length} hand-written + ${seeded.length} background)`);
console.log(`categories ${JSON.stringify(byCat)}`);
console.log(`gender     ${JSON.stringify(byGender)}`);
console.log(`images     ${rows.length} svg, ${(bytes / 1024).toFixed(0)} KB total`);
console.log(`picsum urls remaining: ${noPicsum ? 0 : 'SOME'}`);
console.log(`every listing_url is a search url: ${allSearch}`);
console.log(`marketplaces ${JSON.stringify(rows.reduce((a, r) => ((a[r.marketplace] = (a[r.marketplace] ?? 0) + 1), a), {}))}`);
