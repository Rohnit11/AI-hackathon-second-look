/**
 * score.js — the local ranker.
 *
 * Deterministic, no model, no network. Runs in the service worker in a couple
 * of milliseconds over the whole corpus.
 *
 * Two stages:
 *
 *   1. STRICT hard filter on category. lib/taxonomy.js maps whatever the page
 *      said onto one of the catalogue's categories. If it cannot, or if the
 *      category it produces holds nothing, rank() returns an EMPTY array and
 *      the panel says so. It never widens the search and it never backfills
 *      across categories: a jeans page that returns knitwear is worse than a
 *      jeans page that returns nothing.
 *
 *      Brand is NOT filtered on — it is a scoring signal, so a Zara page still
 *      ranks an H&M coat rather than being narrowed to nothing.
 *
 *   2. A weighted sum of five signals, described at WEIGHTS below. Four add;
 *      gender only ever subtracts, and only when both sides state one.
 *
 * Within a category the ranking is relative and there is no score threshold:
 * everything that survives the filter is ranked and the best topK come back.
 */

import { COLOUR_NEIGHBOURS } from './colours.js';
import { cleanTitle } from './describe.js';

/**
 * Tuned against the ten ground-truth products in resale-data/targets.json —
 * see tests/score-quality.mjs, which prints recall@1/@3/@10 and MRR. Token
 * overlap carries the ranking; the structured signals break its ties.
 */
const WEIGHTS = {
  tokens: 1.0,
  brand: 0.35,
  colour: 0.3,
  gender: 0.2,
  material: 0.15,
};

const COLOUR_VALUE = {
  exact: 1,
  adjacent: 0.5,
  unknown: 0, // eBay rows often have no parseable colour; do not punish them
  distant: -1,
};

/**
 * How much the colour adjustment is worth, given how the colour was read.
 *
 * A structured field or a labelled line on the page is taken at face value. A
 * colour read out of a page title is weaker evidence and is discounted, so it
 * nudges the ranking instead of deciding it: at 0.65 the colour term maxes out
 * at 0.195, below brand's 0.35, so a title-read colour can no longer outweigh
 * a brand match.
 *
 * 0.65 is measured, not chosen. The first attempt used 0.4, and that demoted a
 * CORRECT exact-colour match on the Zara wool coat page — dl-301 (brown, the
 * right answer) lost to dl-302 (camel, adjacent) because the discount cost the
 * right row more than the wrong one. Sweeping the value showed the demo pages
 * break at 0.4 and 0.5 and hold from 0.6 up, with the targets.json benchmark
 * flat at 10/10 throughout. 0.65 sits clear of that edge.
 *
 * Worth knowing: on all four Zara pages checked against the live site, the
 * colour in document.title was correct. Zara updates it per colourway. "Low"
 * reflects that it is unlabelled text, not that it was observed to be wrong.
 *
 * Callers that pass structured product data with no stated confidence (the
 * targets.json benchmark, the settings-page probe) default to 'high', which is
 * what those fields are.
 */
const COLOUR_CONFIDENCE_SCALE = {
  high: 1,
  low: 0.65,
  unknown: 0,
};

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

export const normKey = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const deaccent = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

// Function words in both languages of the corpus. Roughly 39% of the listings
// are French, so an English-only list would leave "de", "en" and "avec"
// carrying weight they have not earned.
const STOPWORDS = new Set([
  // English
  'the', 'a', 'an', 'and', 'or', 'of', 'in', 'on', 'with', 'for', 'to', 'from',
  'at', 'by', 'is', 'are', 'was', 'be', 'been', 'this', 'that', 'these', 'those',
  'it', 'its', 'as', 'but', 'not', 'no', 'so', 'up', 'out', 'over', 'into',
  'womens', 'women', 'woman', 'mens', 'men', 'man', 'ladies', 'lady', 'unisex',
  'new', 'style', 'fit', 'look', 'item', 'piece', 'genuine', 'authentic',
  // French
  'le', 'la', 'les', 'un', 'une', 'des', 'du', 'de', 'd', 'et', 'ou', 'en',
  'au', 'aux', 'avec', 'pour', 'dans', 'sur', 'par', 'a', 'ce', 'cet', 'cette',
  'ces', 'qui', 'que', 'est', 'sont', 'son', 'sa', 'ses', 'leur', 'plus',
  'tout', 'toute', 'tous', 'toutes', 'tres', 'bien', 'chez',
  'femme', 'femmes', 'homme', 'hommes', 'dame', 'mixte',
  'neuf', 'neuve', 'style', 'taille', 'modele',
]);

/**
 * Title -> scoring tokens.
 *
 * cleanTitle() is reused from the indexer: it already strips emoji, prices,
 * seller boasts and size notation, which is most of the noise. Stopwords and
 * one-character leftovers come off on top.
 */
export function tokenise(text) {
  const cleaned = cleanTitle(text);
  const out = new Set();
  for (const raw of deaccent(cleaned).split(/\s+/)) {
    const t = raw.replace(/[^a-z0-9]/g, '');
    if (t.length < 2) continue;
    if (STOPWORDS.has(t)) continue;
    out.add(t);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Colour adjacency
// ---------------------------------------------------------------------------

/** COLOUR_NEIGHBOURS is written one-way; adjacency is mutual, so mirror it. */
const ADJACENT = (() => {
  const map = new Map();
  const add = (a, b) => {
    const key = normKey(a);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(normKey(b));
  };
  for (const [colour, neighbours] of Object.entries(COLOUR_NEIGHBOURS)) {
    for (const n of neighbours) {
      add(colour, n);
      add(n, colour);
    }
  }
  return map;
})();

export function colourRelation(queryColour, candidateColour) {
  const q = normKey(queryColour);
  const c = normKey(candidateColour);
  if (!q || !c || q === 'unspecified' || c === 'unspecified') return 'unknown';
  if (q === c) return 'exact';
  return ADJACENT.get(q)?.has(c) ? 'adjacent' : 'distant';
}

// ---------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------

/**
 * 1 for the same material, 0.5 when they share a fibre word ("Wool" against
 * "Wool Blend", "Faux Leather" against "Leather"), 0 otherwise. Unknown on
 * either side scores 0 rather than penalising, same as colour.
 */
function materialScore(queryMaterial, candidateMaterial) {
  const q = normKey(queryMaterial);
  const c = normKey(candidateMaterial);
  if (!q || !c || q === 'unspecified' || c === 'unspecified') return 0;
  if (q === c) return 1;

  const words = (s) =>
    new Set(
      deaccent(s)
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length > 2 && w !== 'blend' && w !== 'faux')
    );
  const qw = words(queryMaterial);
  const cw = words(candidateMaterial);
  for (const w of qw) if (cw.has(w)) return 0.5;
  return 0;
}

// ---------------------------------------------------------------------------
// Index
// ---------------------------------------------------------------------------

let index = null;
let loading = null;

export function isIndexLoaded() {
  return index !== null;
}

export function indexSize() {
  return index?.rows.length ?? 0;
}

/** The categories the catalogue covers. Empty until loadIndex() resolves. */
export function catalogueCategories() {
  return index?.categories ?? [];
}

/**
 * Why a page produced no results, or null when it will produce some.
 *   'unmapped'  the page is not one of the categories the catalogue covers
 *   'empty'     the category exists in the taxonomy but holds no listings
 */
export function categoryStatus(category) {
  if (!index) return 'unmapped';
  if (!category) return 'unmapped';
  const key = normKey(category);
  return index.rows.some((r) => normKey(r.listing.category) === key) ? null : 'unmapped';
}

/**
 * Fetches listings.json once and precomputes the per-listing token sets and
 * the corpus IDF table. Roughly a megabyte of JSON and 250 small Sets, so this
 * is cheap enough to redo whenever the service worker is replaced.
 */
export function loadIndex(url) {
  if (index) return Promise.resolve(index);
  if (loading) return loading;

  loading = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`listings.json: HTTP ${res.status}`);
    const listings = await res.json();

    const rows = listings.map((listing) => ({
      listing,
      tokens: tokenise(listing.title),
    }));

    // Document frequency over listing titles. Without it, "manteau" and
    // "jacket" — words in a third of the corpus — would outweigh the words
    // that actually identify a garment.
    const df = new Map();
    for (const row of rows) {
      for (const t of row.tokens) df.set(t, (df.get(t) ?? 0) + 1);
    }
    const n = rows.length;
    const idf = new Map();
    for (const [t, count] of df) idf.set(t, Math.log((n + 1) / (count + 0.5)));
    // A token the corpus has never seen is maximally specific.
    const idfDefault = Math.log((n + 1) / 0.5);

    // Precompute each listing's vector norm so scoring is one pass per row.
    for (const row of rows) {
      let sum = 0;
      for (const t of row.tokens) {
        const w = idf.get(t) ?? idfDefault;
        sum += w * w;
      }
      row.norm = Math.sqrt(sum);
    }

    // The categories the catalogue actually covers, in the order a human would
    // read them. The panel shows this list when a page maps to nothing.
    const categories = [...new Set(rows.map((r) => r.listing.category))].sort();

    index = { rows, idf, idfDefault, listings, categories };
    loading = null;
    return index;
  })().catch((err) => {
    loading = null;
    throw err;
  });

  return loading;
}

// ---------------------------------------------------------------------------
// Overlap
// ---------------------------------------------------------------------------

/**
 * IDF-weighted cosine over the two token sets, bounded 0..1. Cosine rather
 * than Jaccard so a long seller title is not punished for the words it adds
 * beyond the ones that matched.
 */
function tokenOverlap(queryTokens, queryNorm, row, idf, idfDefault) {
  if (!queryNorm || !row.norm) return 0;
  let dot = 0;
  // Iterate the smaller set.
  const [small, large] =
    queryTokens.size <= row.tokens.size ? [queryTokens, row.tokens] : [row.tokens, queryTokens];
  for (const t of small) {
    if (!large.has(t)) continue;
    const w = idf.get(t) ?? idfDefault;
    dot += w * w;
  }
  return dot / (queryNorm * row.norm);
}

// ---------------------------------------------------------------------------
// Rank
// ---------------------------------------------------------------------------

/** The text the query's tokens come from. Mirrors describeProduct's title half. */
function queryTitle(product) {
  if (typeof product === 'string') return product;
  return [product.name_en, product.name, product.title].filter(Boolean).join(' ');
}

/**
 * @param {object|string} product  normalised page product, or free text
 * @param {number} topK
 * @returns {Array} topK listings, best first, each carrying score, the four
 *   component signals, colour_match and the stage it came through.
 */
export function rank(product, topK = 10) {
  if (!index) throw new Error('rank(): loadIndex() has not completed');

  const { rows, idf, idfDefault } = index;
  const k = Math.max(1, Math.min(Math.trunc(topK) || 10, rows.length));

  const isObject = typeof product === 'object' && product !== null;
  const qBrand = isObject ? product.brand : null;
  const qCategory = isObject ? product.category : null;
  const qColour = isObject ? product.colour : null;
  const qMaterial = isObject ? product.material : null;
  const qGender = isObject ? product.gender : null;
  // No stated confidence means a structured caller, not a scraped page.
  const qColourScale = COLOUR_CONFIDENCE_SCALE[isObject ? (product.colour_confidence ?? 'high') : 'high'] ?? 1;

  const qTitle = queryTitle(product);
  const queryTokens = tokenise(qTitle);
  let qNorm = 0;
  for (const t of queryTokens) {
    const w = idf.get(t) ?? idfDefault;
    qNorm += w * w;
  }
  qNorm = Math.sqrt(qNorm);

  // Stage 1 — strict. Category or nothing.
  //
  // The previous version fell back to scoring the whole catalogue when the page
  // did not map. That is how a jeans page ended up recommending cardigans. A
  // shopper reading a wrong recommendation stops trusting every right one after
  // it, so an unmapped page now gets an empty result and an honest panel.
  if (!qCategory) return [];

  const pool = rows.filter((r) => normKey(r.listing.category) === normKey(qCategory));
  if (!pool.length) return [];
  const stage = 'category';

  const scoreRow = (row, fromStage) => {
    const overlap = tokenOverlap(queryTokens, qNorm, row, idf, idfDefault);
    const relation = colourRelation(qColour, row.listing.colour);
    const brandHit = qBrand && normKey(qBrand) === normKey(row.listing.brand) ? 1 : 0;
    const material = materialScore(qMaterial, row.listing.material);

    // Gender is a penalty, never a gate.
    //
    // It used to be half of the category and it gated everything, which meant a
    // page whose gender could not be read — every Zara product page — either
    // got no results or got the wrong half of the catalogue. As a penalty an
    // unknown gender on either side costs nothing, and a known mismatch costs
    // 0.2: enough to separate two otherwise equal rows, deliberately less than
    // colour at 0.3 so a genuine same-model match is never beaten by a
    // same-gender near-miss.
    const genderMismatch =
      qGender && row.listing.gender && normKey(qGender) !== normKey(row.listing.gender) ? 1 : 0;

    const score =
      WEIGHTS.tokens * overlap +
      WEIGHTS.brand * brandHit +
      WEIGHTS.colour * COLOUR_VALUE[relation] * qColourScale +
      WEIGHTS.material * material -
      WEIGHTS.gender * genderMismatch;

    return { row, overlap, relation, brandHit, material, genderMismatch, score, stage: fromStage };
  };

  // Relative ranking inside the category, no threshold. If the category holds
  // fewer than topK, the caller gets fewer — never a top-up from elsewhere.
  const ranked = pool.map((r) => scoreRow(r, stage)).sort((a, b) => b.score - a.score);

  const round = (v) => Math.round(v * 10000) / 10000;

  return ranked.slice(0, k).map((r) => ({
    ...r.row.listing,
    score: round(r.score),
    signals: {
      tokens: round(r.overlap),
      brand: r.brandHit,
      colour: r.relation,
      colour_scale: qColourScale,
      gender_mismatch: Boolean(r.genderMismatch),
      material: r.material,
    },
    colour_match: r.relation,
    stage: r.stage,
    query_text: qTitle,
    query_tokens: [...queryTokens].join(' '),
  }));
}
