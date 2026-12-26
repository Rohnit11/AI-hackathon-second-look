/**
 * describe.js — the text side of the index, ported from resale-data/build-index.js.
 *
 * The query string handed to the embedder MUST be built exactly the way the
 * indexed listing strings were, or the query vector lands in a different part
 * of the space from the corpus. Everything here is a straight port: same noise
 * list, same regexes, same field order. Do not "improve" it in isolation —
 * changing it means re-running `npm run index` in resale-data/.
 */

// Phrases sellers add that say nothing about the garment. Longest first so
// "neuf avec etiquette" is removed before a bare "neuf" can match inside it.
const NOISE_PHRASES = [
  // French
  'neuf avec etiquette', 'neuf avec étiquette', 'tres bon etat', 'très bon état',
  'etat impeccable', 'état impeccable', 'comme neuf', 'jamais porte', 'jamais porté',
  'porte 2 fois', 'porté 2 fois', 'envoi rapide', 'envoi soigne', 'envoi soigné',
  'prix ferme', 'petit prix', 'a saisir', 'à saisir', 'px boutique', 'px neuf',
  'collection automne', 'collection hiver', 'tbe', 'bon etat', 'bon état',
  'magnifique', 'superbe', 'sublime', 'tres joli', 'très joli', 'rare',
  // English
  'brand new with tags', 'new with tags', 'sold out online', 'sold out',
  'excellent condition', 'immaculate', 'worn twice', 'worn once', 'as new',
  'free postage', 'free shipping', 'no reserve', 'quick sale', 'bundle discount',
  'must have', 'super cosy', 'cosy', 'gorgeous', 'stunning', 'bnwt', 'vgc',
  'unworn', 'oversized fit',
];

const NOISE_RE = new RegExp(
  `\\b(?:${NOISE_PHRASES.slice().sort((a, b) => b.length - a.length)
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})\\b`,
  'gi'
);

// The seller's size notation, in every form the dataset uses. Size is a filter,
// not a semantic signal, so it is dropped from the embedding text entirely.
const SIZE_RE = [
  /\b(?:taille|size|sz|talla|taglia|gr)\s*[:.]?\s*(?:xxs|xs|xxl|xl|s|m|l|\d{1,2})\b/gi,
  /\bt\.?\s?\d{1,2}\b/gi,
  /\b(?:uk|eu|fr|it|us|de)\s?\d{1,2}\b/gi,
  /\b(?:extra small|extra large|x-?large|x-?small|small|medium|large)\b/gi,
  /(?:^|[\s,\-/|(\[])(?:xxs|xs|xxl|xl)(?=$|[\s,\-/|)\]])/gi,
];

const PRICE_RE = /(?:rrp|px)?\s*[€£$]\s?\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s?[€£$]/gi;
// Emoji and pictographs, plus the variation selector and ZWJ that join them.
const EMOJI_RE = /[\p{Extended_Pictographic}️‍]/gu;

/**
 * Reduces a seller's (or a retailer's) title to the words that describe the
 * garment. Deliberately conservative: it removes noise, it does not translate
 * or guess.
 */
export function cleanTitle(raw) {
  let t = String(raw ?? '').toLowerCase();

  t = t.replace(EMOJI_RE, ' ');
  t = t.replace(PRICE_RE, ' ');
  t = t.replace(NOISE_RE, ' ');
  for (const re of SIZE_RE) t = t.replace(re, ' ');
  // A label whose value a previous rule already removed ('taille t2' -> 'taille').
  t = t.replace(/\b(?:taille|size|sz|talla|taglia)\b/gi, ' ');

  // Separators and leftover punctuation become spaces.
  t = t.replace(/[|/*,\-–—_()[\]!?.:;"'+#~]+/g, ' ');
  // Bare numbers left over (sizes, quantities) carry no meaning here.
  t = t.replace(/\b\d+\b/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();

  // Titles often repeat a word the structured fields already supply. Keep the
  // first occurrence only.
  const seen = new Set();
  return t
    .split(' ')
    .filter((w) => w && (w.length > 1 || /[a-z]/.test(w)) && !seen.has(w) && seen.add(w))
    .join(' ');
}

/**
 * The text that actually gets embedded. Structured fields first because they
 * are clean and reliable, then the salvaged title for anything they miss
 * (cut, collar, pattern, fit).
 */
export function buildDescription(row) {
  const parts = [
    row.brand,
    row.category,
    row.subcategory,
    row.colour,
    row.material,
    cleanTitle(row.title),
  ];
  return parts
    .map((p) => String(p ?? '').toLowerCase().trim())
    .filter((p) => p && p !== 'unspecified')
    .join(' ')
    .replace(/\s+/g, ' ');
}

/** Same string, built from a scraped product instead of a listing. */
export function describeProduct(product) {
  if (typeof product === 'string') return cleanTitle(product);
  return buildDescription({
    brand: product.brand,
    category: product.category,
    subcategory: product.subcategory,
    colour: product.colour,
    material: product.material,
    // Both names: name_en carries the English garment words the model knows,
    // name is the original a listing might echo.
    title: [product.name_en, product.name, product.title].filter(Boolean).join(' '),
  });
}
