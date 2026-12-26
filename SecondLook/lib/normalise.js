/**
 * normalise.js — a raw page extraction folded into the shape resale-data expects.
 *
 * Split out of background.js only so it can be exercised without a browser:
 * tests/normalise-match.mjs runs real page-shaped payloads for all seven target
 * sites through this and straight into match(), which is the one path that has
 * to be right on stage.
 */

import {
  mapGender,
  mapGenderFromPath,
  mapSuggestedGender,
  mapGarment,
  mapCategory,
  mapColourFrom,
  mapMaterial,
  mapBrand,
} from './taxonomy.js';

/**
 * Everything the page said, folded into the shape resale-data expects.
 *
 * The text pool is ordered by how trustworthy each field is for the question
 * being asked, which differs per field: the URL path is the best gender signal
 * and a poor colour signal, the product name is the reverse.
 */
export function normaliseProduct(raw) {
  const name = raw.name ?? '';
  const crumbs = (raw.crumbs ?? []).join(' ');
  const pathWords = String(raw.pathname ?? '').replace(/[-_/]+/g, ' ');

  const garment = mapGarment(name, raw.pageCategory, crumbs, pathWords, raw.description);
  const category = mapCategory(garment?.family);

  /**
   * The English name for the garment, and the only thing that lets a French
   * page match an English listing at all.
   *
   * lib/score.js tokenises the query from name_en + name + title and the
   * candidate from its own title, and compares the two sets. Nothing in that
   * path translates. So on the H&M "Pull Regular Fit à la finition brossée"
   * page every English-titled jumper in the catalogue scored a token overlap of
   * exactly zero — not because it was a poor match but because it shared no
   * WORDS — and 39% of the corpus is on the other side of that line. Leaving
   * this null was costing 3 of the 10 results on the stage page.
   *
   * The subcategory is the right string to use because it IS the corpus
   * vocabulary: every listing carries the same field, and the English half of
   * the catalogue's titles is built from it.
   *
   * Deliberately resolved from the product NAME ALONE, not from the same five
   * sources `garment` above uses. Until now a wrong subcategory cost nothing —
   * score.js never reads the field. Feeding it into the token channel gives it
   * teeth, and the weak sources are where the bad guesses come from: taxonomy's
   * last-resort rule turns a bare "veste" into "Bomber Jacket", so a blazer page
   * that only said "veste" in its breadcrumb would start injecting "bomber" into
   * the query. The product's own name is the tier worth trusting with that.
   * All nine demo pages resolve identically either way, so the guard is free.
   *
   * Colour is NOT included, matching how targets.json writes the field
   * ("Slim Fit Wool Overcoat", "Cable Knit Jumper"). Colour already has its own
   * weighted signal in score.js; adding it here would count it twice.
   */
  const nameEn = mapGarment(name)?.subcategory ?? null;

  // Gender, best evidence first. It never gates anything — lib/score.js applies
  // it as a penalty on mismatch — so a wrong answer costs some ranking quality
  // and an absent one costs nothing at all. Which is why the order stops at
  // sources that describe the product, and never reaches the site's nav tabs.
  const genderSources = [
    { value: mapSuggestedGender(raw.audience), from: 'json-ld audience' },
    { value: mapGenderFromPath(raw.pathname), from: 'url path' },
    { value: mapGender(crumbs), from: 'breadcrumb' },
    { value: mapGender(name, raw.title), from: 'title text' },
  ];
  const genderHit = genderSources.find((s) => s.value);

  // Colour, with how much the source is worth. A structured field or a labelled
  // line on the page is taken at face value; a colour spotted inside a page
  // title is a guess and is scaled down in scoring.
  //
  // The order is the whole fix for the selected-variant bug and it is measured,
  // not assumed. Each source was checked on all three brands' live pages:
  //
  //   variant   JSON-LD, keyed to the URL's own article code. Structured and
  //             unambiguous where it exists (H&M), and the only thing that can
  //             tell 185 variants apart. Absent on Zara and Mango.
  //   swatch    what the page itself marks as chosen. The ONLY source that
  //             survives a colourway switch with no page load — Zara's
  //             document.title stays on the old colour indefinitely after one.
  //   label     rendered "Choisissez une couleur" text. Mango has nothing else.
  //   slot      the page title. LAST, because it is the one that goes stale.
  //
  // `raw.colour` is now the URL-matched variant's colour on a ProductGroup, so
  // it can lead; before this it was hasVariant[0]'s and led everything astray.
  const colourInfo = mapColourFrom([
    { value: raw.colourVariant, confidence: 'high', from: 'json-ld variant matching the url' },
    { value: raw.colour, confidence: 'high', from: 'structured colour field' },
    { value: raw.colourSwatch, confidence: 'high', from: 'selected colour swatch' },
    { value: raw.colourLabel, confidence: 'high', from: 'labelled colour on the page' },
    { value: raw.colourSlot, confidence: 'high', from: 'colour slot in the page title' },
    { value: name, confidence: 'low', from: 'product name' },
    { value: raw.title, confidence: 'low', from: 'document title' },
    { value: raw.description, confidence: 'low', from: 'description' },
  ]);

  const material = mapMaterial(raw.material, name, raw.description, pathWords);
  const { brand, inCorpus } = mapBrand(raw.hostname, raw.brand);

  const price = Number(String(raw.price ?? '').replace(/[^\d.,]/g, '').replace(',', '.'));

  return {
    // Fields match() reads.
    brand,
    category,
    subcategory: garment?.subcategory ?? null,
    colour: colourInfo.colour,
    colour_confidence: colourInfo.confidence,
    gender: genderHit?.value ?? null,
    material,
    name,
    name_en: nameEn,

    // Everything else is for display and diagnosis.
    family: garment?.family ?? null,
    colour_from: colourInfo.from,
    gender_from: genderHit?.from ?? null,
    brandInCorpus: inCorpus,
    price: Number.isFinite(price) && price > 0 ? price : null,
    currency: raw.currency ?? null,
    image: raw.image ?? null,
    url: raw.url,
    hostname: raw.hostname,
    sources: raw.sources ?? [],
  };
}
