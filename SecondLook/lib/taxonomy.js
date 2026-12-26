/**
 * taxonomy.js — glue between a live retail page and the corpus vocabulary.
 *
 * This file is NEW. It is not a port of anything in resale-data/, and it is the
 * part of the extension with the most guesswork in it.
 *
 * The reason it has to exist: match.js pre-filters on `category` with an exact
 * (normalised) string comparison against the four corpus categories, and
 * re-ranks colour against the 21 corpus colour names. A page says "Manteaux"
 * or "Coats & Jackets" and "Camel Brown"; the catalogue says "Outerwear" and
 * "Camel". Without this mapping the strict filter matches nothing and the panel
 * shows its empty state on a page it should have handled.
 *
 * Everything here is keyword matching over normalised text, in English and
 * French, most specific first. It does not call a model and it never throws —
 * an unmapped field comes back null, which the pipeline already handles.
 */

/** Lower-cased, accent-stripped, punctuation-flattened. */
export const norm = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const hasWord = (haystack, word) =>
  new RegExp(`(?:^| )${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$| )`).test(haystack);

const firstHit = (haystack, table) => {
  for (const [value, words] of table) {
    for (const w of words) if (hasWord(haystack, w)) return value;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Gender
// ---------------------------------------------------------------------------

// Ordered women-first only because "homme" is a substring of nothing here;
// both are matched on word boundaries so order is not load-bearing.
// Text only. Single letters and pronouns are gone: `m` and `w` existed for URL
// segments, which mapGenderFromPath now handles properly, and in prose they
// match a size label far more often than a gender.
const GENDER = [
  ["Women's", ['women', 'woman', 'womens', 'ladies', 'femme', 'femmes', 'donna', 'mujer', 'damen', 'dames']],
  ["Men's", ['men', 'man', 'mens', 'homme', 'hommes', 'uomo', 'hombre', 'herren', 'heren']],
];

/**
 * The single riskiest guess in the extension. Getting it wrong does not
 * degrade the result, it inverts it: the hard filter then keeps exactly the
 * half of the corpus that cannot contain the answer. So when no signal is
 * found this returns null, and mapCategory refuses to build a category at all
 * rather than defaulting to one.
 *
 */
/**
 * Gender from URL path segments only.
 *
 * Segments are split on - and _ as well as /, so Zara's `man-knitwear-l681`
 * resolves, and matched against a closed vocabulary with no single letters in
 * it — a bare `/m/` is far more likely to mean "mobile" than "men".
 *
 * Mango puts /homme/ in every product path and H&M puts it in category paths.
 * Zara product paths carry nothing, which is why Zara stays unknown.
 */
const PATH_GENDER = {
  "Men's": new Set(['homme', 'hommes', 'men', 'mens', 'man', 'herren', 'uomo', 'hombre', 'heren']),
  "Women's": new Set(['femme', 'femmes', 'women', 'womens', 'woman', 'ladies', 'damen', 'donna', 'mujer', 'dames']),
};

export function mapGenderFromPath(pathname) {
  const tokens = String(pathname ?? '')
    .toLowerCase()
    .split(/[/\-_.]+/)
    .filter(Boolean);
  for (const t of tokens) {
    for (const [gender, vocab] of Object.entries(PATH_GENDER)) {
      if (vocab.has(t)) return gender;
    }
  }
  return null;
}

/** Normalises schema.org audience.suggestedGender ("male"/"female"). */
export function mapSuggestedGender(value) {
  const n = norm(value);
  if (!n) return null;
  if (/\bmale\b/.test(n) || n === 'men' || n === 'man') return "Men's";
  if (/\bfemale\b/.test(n) || n === 'women' || n === 'woman') return "Women's";
  return null;
}

export function mapGender(...texts) {
  for (const t of texts) {
    const n = norm(t);
    if (!n) continue;
    const hit = firstHit(n, GENDER);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Garment type -> corpus subcategory
// ---------------------------------------------------------------------------

// [subcategory, family, keywords]. Most specific first: "cable knit jumper"
// has to be tested before a bare "jumper", "wool overcoat" before "coat".
const GARMENTS = [
  // --- denim ---
  // Checked first because "jeans" is unambiguous in a way "knit" and "jacket
  // are not. Specific cuts before the generic fallback.
  ['Flare Jeans',        'Denim',     ['flare fit jeans', 'flare jeans', 'jean flare', 'flare fit', 'bootcut', 'patte d eph']],
  ['Wide Leg Jeans',     'Denim',     ['wide leg jeans', 'wide leg', 'loose fit jeans', 'jean large', 'baggy jeans', 'baggy']],
  ['Straight Jeans',     'Denim',     ['straight fit jeans', 'straight jeans', 'jean droit', 'coupe droite jean']],
  ['Slim Jeans',         'Denim',     ['slim fit jeans', 'slim jeans', 'jean slim', 'skinny jeans', 'skinny']],
  ['Regular Jeans',      'Denim',     ['regular jeans', 'regular fit jeans', 'jean regular', 'jeans', 'jean', 'denim']],

  // --- knitwear ---
  ['Cable Knit Jumper',  'Knitwear',  ['cable knit', 'cable', 'torsade', 'torsadee', 'maille torsadee', 'aran']],
  ['Quarter Zip Jumper', 'Knitwear',  ['quarter zip', 'purl knit quarter zip', '1 4 zip', 'col zippe']],
  ['Half Zip Jumper',    'Knitwear',  ['half zip', 'halfzip', 'demi zip']],
  ['Roll Neck Jumper',   'Knitwear',  ['roll neck', 'rollneck', 'col roule']],
  ['Turtleneck',         'Knitwear',  ['turtleneck', 'turtle neck', 'polo neck']],
  ['Mock Neck Jumper',   'Knitwear',  ['mock neck', 'mockneck', 'col montant maille', 'funnel neck']],
  ['V-Neck Jumper',      'Knitwear',  ['v neck', 'vneck', 'col v']],
  ['Knitted Polo',       'Knitwear',  ['knitted polo', 'polo en maille', 'polo maille']],
  ['Knitted Vest',       'Knitwear',  ['knitted vest', 'knit vest', 'sweater vest', 'debardeur maille']],
  ['Knitted Dress',      'Knitwear',  ['knitted dress', 'knit dress', 'robe en maille', 'robe pull', 'jumper dress']],
  ['Wrap Cardigan',      'Knitwear',  ['wrap cardigan', 'cache coeur', 'gilet cache coeur']],
  ['Cardigan',           'Knitwear',  ['cardigan', 'gilet en maille', 'gilet maille']],
  ['Crew Neck Jumper',   'Knitwear',  ['crew neck', 'crewneck', 'col rond maille', 'jumper', 'sweater', 'pull', 'pullover', 'maille', 'knit', 'knitwear', 'tricot']],

  // --- outerwear ---
  // Specific silhouettes first. A bare "coat" / "manteau" / "jacket" / "veste"
  // is the least informative token on the page, so it is tested last — without
  // that ordering "wool look trench coat" resolves to Wool Coat.
  ['Trench Coat',        'Outerwear', ['trench', 'trench coat', 'impermeable']],
  ['Faux Fur Coat',      'Outerwear', ['faux fur', 'fausse fourrure', 'teddy coat', 'teddy']],
  ['Shearling Jacket',   'Outerwear', ['shearling', 'peau lainee', 'sheepskin', 'aviator jacket']],
  ['Puffer Jacket',      'Outerwear', ['puffer', 'doudoune', 'down jacket', 'padded jacket']],
  ['Quilted Jacket',     'Outerwear', ['quilted', 'matelassee', 'matelasse']],
  ['Parka',              'Outerwear', ['parka']],
  ['Biker Jacket',       'Outerwear', ['biker', 'perfecto', 'leather jacket', 'veste en cuir', 'veste effet cuir', 'moto jacket']],
  ['Bomber Jacket',      'Outerwear', ['bomber', 'blouson aviateur', 'varsity', 'blouson']],
  ['Field Jacket',       'Outerwear', ['field jacket', 'veste militaire', 'utility jacket', 'saharienne']],
  ['Overshirt',          'Outerwear', ['overshirt', 'surchemise', 'shacket', 'chore jacket']],
  ['Blazer',             'Outerwear', ['blazer', 'veste de costume', 'tailored jacket']],
  ['Cape',               'Outerwear', ['cape', 'poncho']],
  ['Gilet',              'Outerwear', ['gilet sans manches', 'body warmer', 'bodywarmer', 'vest jacket']],
  ['Wool Overcoat',      'Outerwear', ['overcoat', 'wool overcoat', 'pardessus', 'manteau long']],
  ['Wool Coat',          'Outerwear', ['wool coat', 'manteau en laine', 'manteau laine', 'caban', 'peacoat']],
  ['Wool Coat',          'Outerwear', ['coat', 'manteau', 'coats', 'manteaux']],

  // --- t-shirts ---
  // After knitwear so "knitted polo" cannot be taken by "polo", and after
  // outerwear so nothing here can swallow a jacket.
  ['Relaxed Fit T-Shirt','T-Shirts',  ['t shirt relaxed', 'relaxed fit t shirt', 'tshirt relaxed', 't shirt oversize', 'tee relaxed']],
  ['Oversized T-Shirt',  'T-Shirts',  ['oversized t shirt', 'oversize t shirt', 'tshirt oversize']],
  ['Long Sleeve T-Shirt','T-Shirts',  ['long sleeve t shirt', 't shirt manches longues', 'longsleeve']],
  ['Polo Shirt',         'T-Shirts',  ['polo shirt', 'polo']],
  ['Crew Neck T-Shirt',  'T-Shirts',  ['t shirt', 'tshirt', 'tee shirt', 't shirts', 'camiseta', 'tee']],

  // Last of all: the family is certain, the silhouette is a best guess.
  ['Bomber Jacket',      'Outerwear', ['jacket', 'veste', 'vestes', 'outerwear']],
];

/**
 * @returns {{subcategory: string, family: 'Knitwear'|'Outerwear'} | null}
 */
export function mapGarment(...texts) {
  for (const t of texts) {
    const n = norm(t);
    if (!n) continue;
    for (const [subcategory, family, words] of GARMENTS) {
      for (const w of words) if (hasWord(n, w)) return { subcategory, family };
    }
  }
  return null;
}

/**
 * The catalogue's category is now just the garment family.
 *
 * It used to be "<gender> <family>". That died on contact with the demo sites:
 * Zara and Mango product pages carry no gender signal the extractor can trust —
 * no JSON-LD, nothing in og:, no gender segment in the URL — and under a strict
 * filter a wrong guess is worse than no guess, because it returns exactly the
 * half of the catalogue that cannot hold the answer.
 *
 * mapGender still exists and is still reported in the debug strip, because
 * knowing the page was a men's page is useful to a human. It is not used here.
 */
export function mapCategory(family) {
  return family ?? null;
}

// ---------------------------------------------------------------------------
// Colour
// ---------------------------------------------------------------------------

// Exactly the 21 colour names that appear in listings.json. Anything mapped to
// a name outside this list would be scored 'distant' against every candidate.
const COLOURS = [
  // Denim shades first: on a jeans page "bleu denim" and "mid blue" have to
  // beat the generic "blue" entry further down, which maps to Navy.
  ['Washed Black',    ['washed black', 'noir delave', 'black washed', 'faded black']],
  ['Light Wash',      ['light wash', 'light blue denim', 'bleu clair denim', 'delave clair']],
  ['Mid Blue',        ['mid blue', 'midblue', 'bleu denim', 'mid wash', 'medium blue', 'bleu moyen', 'denim blue']],
  ['Indigo',          ['indigo', 'raw denim', 'brut']],
  ['White',           ['white', 'blanc', 'blanche', 'optic white']],
  ['Off White',       ['off white', 'offwhite', 'blanc casse', 'winter white']],
  ['Chocolate Brown', ['chocolate', 'chocolat', 'dark brown', 'brun', 'marron fonce', 'espresso']],
  ['Charcoal',        ['dark grey', 'dark gray', 'gris fonce', 'anthracite', 'charcoal']],
  ['Grey Marl',       ['grey marl', 'gray marl', 'marl', 'gris chine', 'heather grey', 'heather gray']],
  ['Forest Green',    ['forest green', 'vert fonce', 'dark green', 'bottle green', 'vert sapin']],
  ['Dusty Pink',      ['dusty pink', 'rose poudre', 'blush', 'old rose', 'vieux rose', 'pink', 'rose']],
  ['Ice Blue',        ['ice blue', 'bleu glace', 'light blue', 'bleu clair', 'sky blue', 'powder blue']],
  ['Burgundy',        ['burgundy', 'bordeaux', 'wine', 'maroon', 'lie de vin']],
  ['Oatmeal',         ['oatmeal', 'avoine', 'porridge']],
  ['Mustard',         ['mustard', 'moutarde', 'ochre', 'ocre', 'curry']],
  ['Chocolate Brown', ['brown', 'marron']],
  ['Forest Green',    ['green', 'vert']],
  ['Camel',           ['camel', 'chameau', 'tan', 'caramel']],
  ['Beige',           ['beige', 'sand', 'sable', 'nude']],
  ['Ecru',            ['ecru', 'mid ecru', 'ivory', 'ivoire', 'natural']],
  ['Cream',           ['cream', 'creme', 'ecru cream', 'vanilla']],
  ['Black',           ['black', 'noir', 'noire']],
  ['Navy',            ['navy', 'navy blue', 'marine', 'bleu marine', 'bleu nuit', 'bleu fonce', 'dark blue', 'midnight', 'blue', 'bleu']],
  ['Stone',           ['stone', 'pierre', 'greige', 'mastic']],
  ['Khaki',           ['khaki', 'kaki', 'olive', 'army']],
  ['Sage',            ['sage', 'sauge', 'vert d eau', 'eucalyptus']],
  ['Taupe',           ['taupe']],
  ['Rust',            ['rust', 'rouille', 'terracotta', 'brique', 'orange']],
  ['Grey Marl',       ['grey', 'gray', 'gris']],
];

/**
 * Retail sites name colours for marketing ("Soft Camel Melange"), the corpus
 * names them plainly. Unmapped returns null, which colourRelation() reads as
 * 'unknown' — a zero adjustment, not a penalty.
 */
/**
 * Colour plus how much to trust it.
 *
 * Colour extraction is the shakiest part of the pipeline and it differs per
 * site: H&M and Mango state it somewhere structured or labelled, Zara only
 * spells it inside document.title. Those are not the same quality of evidence
 * and lib/score.js scales the COLOUR_NEIGHBOURS adjustment accordingly, so a
 * guess nudges the ranking instead of deciding it.
 *
 * @param {Array<{value: any, confidence: 'high'|'low', from: string}>} sources
 *   in order of trust, most trusted first.
 * @returns {{colour: string|null, confidence: 'high'|'low'|'unknown', from: string|null}}
 */
export function mapColourFrom(sources) {
  for (const source of sources ?? []) {
    const hit = mapColour(source?.value);
    if (hit) return { colour: hit, confidence: source.confidence, from: source.from };
  }
  return { colour: null, confidence: 'unknown', from: null };
}

export function mapColour(...texts) {
  for (const t of texts) {
    const n = norm(t);
    if (!n) continue;
    const hit = firstHit(n, COLOURS);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Material
// ---------------------------------------------------------------------------

// Material is not filtered on and not re-ranked; it only sharpens the embedded
// string. A wrong guess costs a little similarity, never a candidate.
const MATERIALS = [
  // Denim first: a jeans page says "cotton denim", and plain 'Cotton' further
  // down would swallow it. 'jean'/'jeans' is here because H&M states the fibre
  // as "Coton/Élasthanne" and only the product name says it is denim.
  ['Cotton Denim',        ['cotton denim', 'denim coton', 'denim', 'jean', 'jeans']],
  ['Cotton Jersey',       ['jersey', 'interlock', 'maille fine', 'single jersey']],
  ['Wool-Cashmere Blend', ['wool cashmere', 'laine cachemire']],
  ['Merino Wool',         ['merino', 'merinos']],
  ['Lambswool',           ['lambswool', 'laine d agneau']],
  ['Cashmere',            ['cashmere', 'cachemire']],
  ['Alpaca Blend',        ['alpaca', 'alpaga']],
  ['Mohair Blend',        ['mohair']],
  ['Faux Shearling',      ['faux shearling', 'sherpa', 'peau lainee synthetique']],
  ['Faux Leather',        ['faux leather', 'effet cuir', 'simili cuir', 'imitation cuir', 'polyurethane']],
  ['Faux Suede',          ['faux suede', 'effet daim', 'suedine']],
  ['Faux Fur',            ['faux fur', 'fausse fourrure']],
  ['Recycled Polyester',  ['recycled polyester', 'polyester recycle']],
  ['Polyester Blend',     ['polyester blend', 'melange polyester']],
  ['Viscose Blend',       ['viscose', 'lyocell', 'modal', 'tencel']],
  ['Acrylic Blend',       ['acrylic blend', 'melange acrylique']],
  ['Linen Blend',         ['linen', 'lin']],
  ['Cotton Blend',        ['cotton blend', 'melange coton']],
  ['Wool Blend',          ['wool blend', 'laine melangee', 'melange de laine', 'melange laine']],
  ['Corduroy',            ['corduroy', 'velours cotele']],
  ['Leather',             ['leather', 'cuir']],
  ['Down',                ['down', 'duvet']],
  ['Nylon',               ['nylon', 'polyamide']],
  ['Acrylic',             ['acrylic', 'acrylique']],
  ['Polyester',           ['polyester']],
  ['Cotton',              ['cotton', 'coton']],
  ['Wool',                ['wool', 'laine']],
];

export function mapMaterial(...texts) {
  for (const t of texts) {
    const n = norm(t);
    if (!n) continue;
    const hit = firstHit(n, MATERIALS);
    if (hit) return hit;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Brand
// ---------------------------------------------------------------------------

/**
 * The corpus holds seven brands. Three of the seven target sites (asos.com,
 * amazon.fr, nike.com) are not among them and never will be, so a query from
 * those pages carries a brand the corpus cannot match. That is fine and
 * deliberate: match.js relaxes brand the moment fewer than
 * MIN_BRAND_CANDIDATES survive, so those pages fall back to a category-only
 * search. It is worth knowing that is what is happening on stage.
 */
const CORPUS_BRANDS = ['Zara', 'H&M', 'Mango', 'COS', 'Uniqlo', 'Massimo Dutti', 'Sézane'];

const BRAND_BY_HOST = [
  [/(^|\.)zara\.com$/, 'Zara'],
  [/(^|\.)hm\.com$/, 'H&M'],
  [/(^|\.)www2\.hm\.com$/, 'H&M'],
  [/(^|\.)mango\.com$/, 'Mango'],
  [/(^|\.)shop\.mango\.com$/, 'Mango'],
  [/(^|\.)uniqlo\.com$/, 'Uniqlo'],
  [/(^|\.)cosstores\.com$/, 'COS'],
  [/(^|\.)massimodutti\.com$/, 'Massimo Dutti'],
  [/(^|\.)sezane\.com$/, 'Sézane'],
  [/(^|\.)asos\.com$/, 'ASOS'],
  [/(^|\.)nike\.com$/, 'Nike'],
  [/(^|\.)amazon\.fr$/, null], // marketplace: the brand is on the page, not the host
];

/** Normalises a brand string onto the corpus spelling when it is one of ours. */
export function canonicaliseBrand(raw) {
  const n = norm(raw);
  if (!n) return null;
  for (const b of CORPUS_BRANDS) if (norm(b) === n) return b;
  // 'H&M' normalises to 'h m'; a page may say 'HM' or 'H and M'.
  if (['hm', 'h m', 'h and m'].includes(n)) return 'H&M';
  if (n === 'cos' || n === 'cos stores') return 'COS';
  if (n === 'sezane') return 'Sézane';
  return null;
}

/**
 * @param {string} hostname
 * @param {string|null} pageBrand  brand as stated by JSON-LD / og: / the page
 * @returns {{brand: string|null, inCorpus: boolean}}
 */
export function mapBrand(hostname, pageBrand) {
  const fromPage = canonicaliseBrand(pageBrand);
  if (fromPage) return { brand: fromPage, inCorpus: true };

  const host = String(hostname ?? '').toLowerCase();
  for (const [re, brand] of BRAND_BY_HOST) {
    if (re.test(host)) {
      if (brand === null) break;
      const canon = canonicaliseBrand(brand);
      return { brand: canon ?? brand, inCorpus: Boolean(canon) };
    }
  }
  const raw = String(pageBrand ?? '').trim();
  return { brand: raw || null, inCorpus: false };
}

export { CORPUS_BRANDS };
