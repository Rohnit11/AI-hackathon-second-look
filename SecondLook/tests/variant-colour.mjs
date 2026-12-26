/**
 * tests/variant-colour.mjs — the extracted colour must follow the SELECTED
 * colourway, on every site, in every way a shopper can change it.
 *
 *   node tests/variant-colour.mjs
 *
 * Not a fixture per page. Each site is a MODEL: given a colourway, it returns
 * the signals that site actually publishes — JSON-LD variants, swatch DOM
 * state, rendered text, document.title. Every field in every model was read off
 * the live page (see content/variant.js for the capture notes); nothing here is
 * invented. The test then switches colourway, re-scans, and asserts the colour
 * moved with the selection.
 *
 * Two layers, because the bug could live in either:
 *   1. the readers in content/variant.js, driven directly
 *   2. lib/normalise.js's PRIORITY between them, driven end to end — which is
 *      where "Bleu denim" has to beat a stale title still saying "Mid-blue"
 *
 * The case that matters most is Zara's soft switch: the page never reloads, so
 * document.title keeps the old colour while the swatch tells the truth. A test
 * that only ever cold-loads a URL would pass without covering it.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// content/variant.js is a classic content script, not a module. Run it in a
// sandbox and take its globalThis export — the same code the browser loads.
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(await readFile(path.join(ROOT, 'content/variant.js'), 'utf8'), sandbox);
const SL = sandbox.SL_VARIANT;

const { normaliseProduct } = await import(`file://${ROOT}/lib/normalise.js`);

// ---------------------------------------------------------------------------
// Swatch shorthand — mirrors describeSwatch() in content/extract.js
// ---------------------------------------------------------------------------

const swatch = (name, attrs = {}, extra = {}) => ({
  className: extra.className ?? '',
  attrs: { 'aria-current': null, 'aria-selected': null, 'aria-checked': null, 'aria-pressed': null, ...attrs },
  checked: extra.checked ?? false,
  ariaLabel: extra.ariaLabel ?? null,
  title: null,
  srText: extra.srText ?? null,
  imgAlt: null,
  text: extra.text ?? name,
});

// ---------------------------------------------------------------------------
// H&M — JSON-LD ProductGroup, colourway in the URL's article code
// ---------------------------------------------------------------------------

// Real sku shape: <group 1309974><colour 005><size 013>. The live page carries
// 185 of these across 9 colour codes; four codes are enough to prove the rule,
// including two that share a colour name and the 003/Noir that sorts FIRST and
// was what the old hasVariant[0] read returned.
const HM_VARIANTS = [
  { sku: '1309974003013', color: 'Noir' },
  { sku: '1309974003014', color: 'Noir' },
  { sku: '1309974004013', color: 'Bleu denim clair' },
  { sku: '1309974005013', color: 'Bleu denim' },
  { sku: '1309974005016', color: 'Bleu denim' },
  { sku: '1309974006013', color: 'Bleu denim foncé' },
  { sku: '1309974017013', color: 'Marron denim foncé' },
];

const hm = (code, colourName) => ({
  site: 'H&M',
  hostname: 'www2.hm.com',
  name: 'Regular Jeans',
  pathname: `/fr_fr/productpage.${code}.html`,
  url: `https://www2.hm.com/fr_fr/productpage.${code}.html`,
  title: `Regular Jeans - ${colourName} - HOMME | H&M FR`,
  ldVariants: HM_VARIANTS,
  // H&M marks the chosen swatch with aria-checked on an <a> to that colourway.
  swatches: ['Noir', 'Bleu denim clair', 'Bleu denim', 'Bleu denim foncé'].map((c) =>
    swatch(c, { 'aria-checked': c === colourName ? 'true' : 'false' }, { ariaLabel: c })
  ),
  lines: ['Prix membre23,99 €', 'COULEURS:', colourName, 'VOIR DES ARTICLES SIMILAIRES'],
  material: 'Coton/Élasthanne',
  audience: 'male',
  crumbs: ['HM.com', 'Homme', 'Jeans', 'Coupe regular', 'Regular Jeans'],
});

// ---------------------------------------------------------------------------
// Zara — no JSON-LD; swatch is truth, title lags
// ---------------------------------------------------------------------------

const ZARA_COLOURS = ['Mid-blue', 'Charcoal', 'Black', 'Grey'];

/**
 * @param selected   the colourway the swatches say is chosen
 * @param titleShows the colour still written in document.title. On a cold load
 *   these agree. After an in-page switch they do NOT, and that is the point.
 */
const zara = (selected, titleShows, search = '') => ({
  site: 'Zara',
  hostname: 'www.zara.com',
  name: 'FLARE FIT JEANS',
  pathname: '/fr/en/flare-fit-jeans-p00840444.html',
  url: `https://www.zara.com/fr/en/flare-fit-jeans-p00840444.html${search}`,
  title: `FLARE FIT JEANS - ${titleShows} | ZARA France`,
  ldVariants: [],
  swatches: ZARA_COLOURS.map((c) =>
    swatch(c, { 'aria-current': c === selected ? 'true' : 'false' }, {
      className: c === selected
        ? 'product-detail-color-item__color-button product-detail-color-item__color-button--is-selected'
        : 'product-detail-color-item__color-button',
      srText: c,
      text: c,
    })
  ),
  lines: ['FLARE FIT JEANS', '49,95 €'],
  description: 'Flare fit jeans crafted from cotton denim. Five-pocket design.',
  crumbs: [],
});

// ---------------------------------------------------------------------------
// Mango — no JSON-LD, no colour in the title, no marked swatch. Label only.
// ---------------------------------------------------------------------------

const mango = (code, colourName) => ({
  site: 'Mango',
  hostname: 'shop.mango.com',
  name: 'Manteau laine croisé boutons',
  pathname: `/fr/fr/p/homme/manteaux/laine/manteau-laine-croise-boutons/37047884/${code}/00`,
  url: `https://shop.mango.com/fr/fr/p/homme/manteaux/laine/manteau-laine-croise-boutons/37047884/${code}/00`,
  title: 'Manteau laine croisé boutons - Homme | MANGO France métropolitaine',
  ldVariants: [],
  // Mango renders the OTHER colourways as plain links and marks none of them.
  swatches: [swatch('autre couleur'), swatch('autre couleur')],
  lines: ['149,99 €', 'Choisissez une couleur', colourName, 'Le mannequin porte la taille M.'],
  material: 'laine',
  crumbs: [],
});

// ---------------------------------------------------------------------------
// The scan — exactly what content/extract.js does, minus the DOM
// ---------------------------------------------------------------------------

function scan(page) {
  const colourVariant = SL.variantColour(page.ldVariants, page.pathname);
  return {
    hostname: page.hostname,
    pathname: page.pathname,
    url: page.url,
    title: page.title,
    name: page.name,
    // On a ProductGroup the merged colour IS the url-matched variant's, or none.
    colour: page.ldVariants.length ? colourVariant : null,
    colourVariant,
    colourSwatch: SL.selectedSwatchColour(page.swatches)?.colour ?? null,
    colourLabel: SL.colourFromLines(page.lines),
    colourSlot: SL.titleColourSlot(page.title, page.name),
    material: page.material ?? null,
    description: page.description ?? null,
    audience: page.audience ?? null,
    crumbs: page.crumbs ?? [],
    sources: [],
  };
}

// ---------------------------------------------------------------------------
// Cases: every one is a SWITCH, asserted before and after
// ---------------------------------------------------------------------------

const CASES = [
  {
    what: 'H&M — switch colourway by URL article code (1309974005 -> 003)',
    from: { page: hm('1309974005', 'Bleu denim'), raw: 'Bleu denim', corpus: 'Mid Blue' },
    to: { page: hm('1309974003', 'Noir'), raw: 'Noir', corpus: 'Black' },
  },
  {
    what: 'H&M — a later colourway, so first-variant order cannot fake a pass',
    from: { page: hm('1309974003', 'Noir'), raw: 'Noir', corpus: 'Black' },
    to: { page: hm('1309974017', 'Marron denim foncé'), raw: 'Marron denim foncé', corpus: 'Chocolate Brown' },
  },
  {
    what: 'Zara — SOFT switch, no page load: title stays stale, swatch moves',
    from: { page: zara('Mid-blue', 'Mid-blue'), raw: 'Mid-blue', corpus: 'Mid Blue' },
    // The real page after clicking Charcoal: ?v1= appears, title unchanged.
    to: { page: zara('Charcoal', 'Mid-blue', '?v1=545461699'), raw: 'Charcoal', corpus: 'Charcoal' },
  },
  {
    what: 'Zara — cold load of the same colourway URL, title now agrees',
    from: { page: zara('Mid-blue', 'Mid-blue'), raw: 'Mid-blue', corpus: 'Mid Blue' },
    to: { page: zara('Charcoal', 'Charcoal', '?v1=545461699'), raw: 'Charcoal', corpus: 'Charcoal' },
  },
  {
    what: 'Mango — switch colourway by URL segment (57 -> 99), label follows',
    from: { page: mango('57', 'Bleu nuit'), raw: 'Bleu nuit', corpus: 'Navy' },
    to: { page: mango('99', 'Noir'), raw: 'Noir', corpus: 'Black' },
  },
];

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

let failures = 0;
const pad = (s, n) => String(s).padEnd(n);

const check = (label, got, want) => {
  const ok = got === want;
  if (!ok) failures++;
  console.log(`    ${ok ? '✓' : '✗'} ${pad(label, 46)} ${ok ? got : `got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`}`);
};

console.log('\nThe extracted colour must follow the selected colourway.\n');

for (const c of CASES) {
  console.log('─'.repeat(96));
  console.log(c.what);

  for (const [stage, side] of [['before switch', c.from], ['after switch ', c.to]]) {
    const raw = scan(side.page);
    const product = normaliseProduct(raw);
    console.log(`  ${stage}`);
    check('raw colour read off the page', raw.colourVariant ?? raw.colourSwatch ?? raw.colourLabel ?? raw.colourSlot, side.raw);
    check('colour after normalisation', product.colour, side.corpus);
    check('confidence is high, not a guess', product.colour_confidence, 'high');
    if (stage.startsWith('after')) console.log(`      decided by: ${product.colour_from}`);
  }

  // The switch has to have actually moved something, or the case proves nothing.
  const a = normaliseProduct(scan(c.from.page)).colour;
  const b = normaliseProduct(scan(c.to.page)).colour;
  if (a === b) {
    failures++;
    console.log(`    ✗ colour did not change across the switch (${a} both sides)`);
  }
}

// ---------------------------------------------------------------------------
// Regression guards — the exact shapes of the bug this fixes
// ---------------------------------------------------------------------------

console.log('─'.repeat(96));
console.log('regression guards');

// 1. hasVariant[0] must never be the answer just because it is first.
const firstVariantColour = HM_VARIANTS[0].color;
const onFiveOhFive = normaliseProduct(scan(hm('1309974005', 'Bleu denim')));
check('not hasVariant[0] ("Noir") on /005', onFiveOhFive.colour === 'Black' ? 'Black' : onFiveOhFive.colour, 'Mid Blue');
if (firstVariantColour !== 'Noir') { failures++; console.log('    ✗ guard is stale: HM_VARIANTS[0] is no longer Noir'); }

// 2. An article code matching no variant must yield nothing, not variant[0].
check('unknown article code -> no ld colour', SL.variantColour(HM_VARIANTS, '/fr_fr/productpage.1309974099.html'), null);

// 3. Two variants disagreeing under one code must yield nothing.
check(
  'ambiguous code -> no ld colour',
  SL.variantColour([{ sku: '111111222001', color: 'Red' }, { sku: '111111222002', color: 'Blue' }], '/p/111111222.html'),
  null
);

// 4. Mango marks no swatch: the reader must decline rather than pick one.
check('no marked swatch -> null', SL.selectedSwatchColour(mango('57', 'Bleu nuit').swatches), null);

// 5. aria-current="false" is not selected. Zara sets it on every other swatch.
check(
  'aria-current="false" is not selected',
  SL.selectedSwatchColour([swatch('Black', { 'aria-current': 'false' }), swatch('Grey', { 'aria-current': 'false' })]),
  null
);

// 6. The label reader must handle H&M's plural-with-colon, which the original
//    singular-only pattern missed entirely.
check('"COULEURS:" plural label', SL.colourFromLines(['COULEURS:', 'Bleu denim']), 'Bleu denim');
check('inline "Couleur: X"', SL.colourFromLines(['Couleur: Noir']), 'Noir');
check('label with no colour after it', SL.colourFromLines(['Choisissez une couleur', '28/30']), null);

console.log('─'.repeat(96));
console.log(failures === 0 ? `\n✓ colour follows the selected variant on all ${CASES.length} switches\n` : `\n✗ ${failures} failure(s)\n`);
process.exitCode = failures ? 1 : 0;
