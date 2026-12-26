/**
 * tests/demo-pages.data.mjs — the eight demo pages, as content/extract.js emits
 * them.
 *
 * Every field here was read off the live site, not invented — including the
 * colourVariant / colourSwatch values, which were re-checked on 2026-09-13.
 * Shared by
 * tests/demo-pages.mjs (the rehearsal sheet) and tests/ab-demo.mjs (the
 * Local-vs-AI comparison) so the two can never drift apart.
 */

/**
 * Mirrors content/extract.js readTitleColourSlot. A content script cannot be
 * imported, so this is a deliberate duplicate; if one changes, change both.
 */
const TAIL_NOISE = /^(hommes?|femmes?|men|mens|man|women|womens|woman|kids?|enfants?|unisex)$/i;
export function titleColourSlot(title, name) {
  if (!title || !name) return null;
  const head = title.split('|')[0].trim();
  const n = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!n(head).startsWith(n(name))) return null;
  const rest = head.slice(name.length).replace(/^[\s\-–—:]+/, '');
  const colour = rest.split(/\s+[-–—]\s+/).filter(Boolean).filter((p) => !TAIL_NOISE.test(p.trim()))[0];
  return colour && colour.length <= 32 ? colour.trim() : null;
}

/** Adds what the content script would have derived, so callers get a real payload. */
export const asExtracted = (page) => ({ ...page, colourSlot: titleColourSlot(page.title, page.name) });

export const ZARA = { hostname: 'www.zara.com', sources: ['og'], looksLikeProduct: true, crumbs: [] };
const HM = { hostname: 'www2.hm.com', sources: ['json-ld (ProductGroup)', 'og'], looksLikeProduct: true, brand: 'H&M' };
const MANGO = { hostname: 'shop.mango.com', sources: ['og', 'page text'], looksLikeProduct: true, crumbs: [] };

export const PAGES = [
  {
    n: 1,
    ...ZARA,
    label: 'Zara — Flare Fit Jeans (Charcoal)',
    url: 'https://www.zara.com/fr/en/flare-fit-jeans-p00840444.html',
    pathname: '/fr/en/flare-fit-jeans-p00840444.html',
    title: 'FLARE FIT JEANS - Charcoal | ZARA France',
    colourSwatch: 'Charcoal',
    name: 'FLARE FIT JEANS',
    description:
      'Model height: 186 cm. Fitted at the top and flared from the knee. Mid-waist. Rigid fabric. Flare fit jeans crafted from cotton denim. Five-pocket design. Washed effect. Raw hem.',
    price: '49.95',
    expect: { category: 'Denim', id: 'dl-101', type: 'EXACT MATCH' },
  },
  {
    n: 2,
    ...ZARA,
    label: 'Zara — Flare Fit Jeans (Mid-blue, the page default)',
    url: 'https://www.zara.com/fr/en/flare-fit-jeans-p00840444.html',
    pathname: '/fr/en/flare-fit-jeans-p00840444.html',
    title: 'FLARE FIT JEANS - Mid-blue | ZARA France',
    colourSwatch: 'Mid-blue',
    name: 'FLARE FIT JEANS',
    description:
      'Model height: 186 cm. Flare fit jeans crafted from cotton denim. Five-pocket design. Washed effect. Raw hem.',
    price: '49.95',
    expect: { category: 'Denim', id: 'dl-102', type: 'EXACT MATCH' },
  },
  {
    n: 3,
    ...HM,
    label: 'H&M — Regular Jeans',
    url: 'https://www2.hm.com/fr_fr/productpage.1309974005.html',
    pathname: '/fr_fr/productpage.1309974005.html',
    // hasVariant[0] on this page is "Noir"; the URL's article code
    // 1309974005 resolves to "Bleu denim". Reading the first variant was the bug.
    colourVariant: 'Bleu denim',
    colourLabel: 'Bleu denim',
    title: 'Regular Jeans - Bleu denim - HOMME | H&M FR',
    name: 'Regular Jeans',
    material: 'Coton/Élasthanne',
    audience: 'male',
    crumbs: ['HM.com', 'Homme', 'Jeans', 'Coupe regular', 'Regular Jeans'],
    price: '39.99',
    currency: 'EUR',
    expect: { category: 'Denim', id: 'dl-201', type: 'EXACT MATCH' },
  },
  {
    n: 4,
    ...ZARA,
    label: 'Zara — Relaxed Fit Wool Blend Coat',
    url: 'https://www.zara.com/fr/en/relaxed-fit-wool-blend-coat-p08281615.html',
    pathname: '/fr/en/relaxed-fit-wool-blend-coat-p08281615.html',
    colourSwatch: 'Brown',
    title: 'RELAXED FIT WOOL BLEND COAT - Brown | ZARA France',
    name: 'RELAXED FIT WOOL BLEND COAT',
    description:
      'Model height: 188 cm. Relaxed fit coat made of a wool blend. Featuring a notched lapel collar, long sleeves with buttoned cuffs, welt pockets at the hip.',
    price: '89.95',
    expect: { category: 'Outerwear', id: 'dl-301', type: 'EXACT MATCH' },
  },
  {
    n: 5,
    ...MANGO,
    label: 'Mango — Manteau laine croisé boutons',
    url: 'https://shop.mango.com/fr/fr/p/homme/manteaux/laine/manteau-laine-croise-boutons/37047884/57/00',
    pathname: '/fr/fr/p/homme/manteaux/laine/manteau-laine-croise-boutons/37047884/57/00',
    title: 'Manteau laine croisé boutons - Homme | MANGO France métropolitaine',
    name: 'Manteau laine croisé boutons - Homme',
    colourLabel: 'Bleu nuit',
    description:
      'Silhouette droite. Tissu de laine mélangé. Modèle court. Col à revers larges. Deux poches passepoilées à l’avant. Fermeture croisée à huit boutons.',
    price: '149.99',
    expect: { category: 'Outerwear', id: 'dl-401', type: 'EXACT MATCH' },
  },
  {
    n: 6,
    ...ZARA,
    label: 'Zara — Purl Knit Quarter-Zip Jumper',
    url: 'https://www.zara.com/fr/en/purl-knit-quarter-zip-jumper-p03332310.html',
    pathname: '/fr/en/purl-knit-quarter-zip-jumper-p03332310.html',
    colourSwatch: 'Navy blue',
    title: 'PURL KNIT QUARTER-ZIP JUMPER - Navy blue | ZARA France',
    name: 'PURL KNIT QUARTER-ZIP JUMPER',
    description:
      'Model height: 188 cm. Regular fit jumper made from cotton yarn. High neck with a front zip fastening. Long sleeves. Ribbed trims.',
    price: '49.95',
    expect: { category: 'Knitwear', id: 'dl-501', type: 'EXACT MATCH' },
  },
  {
    n: 7,
    ...HM,
    label: 'H&M — Pull Regular Fit à la finition brossée',
    url: 'https://www2.hm.com/fr_fr/productpage.1341516004.html',
    pathname: '/fr_fr/productpage.1341516004.html',
    // hasVariant[0] on this page is "Beige clair chiné"; the URL's article code
    // 1341516004 resolves to "Bleu foncé". Reading the first variant was the bug.
    colourVariant: 'Bleu foncé',
    colourLabel: 'Bleu foncé',
    title: 'Pull Regular Fit à la finition brossée - Bleu foncé - HOMME | H&M FR',
    name: 'Pull Regular Fit à la finition brossée',
    material: 'Polyester/Acrylique/Laine/Élasthanne',
    audience: 'male',
    crumbs: ['HM.com', 'Homme', 'Pulls et gilets', 'Pulls', 'Pull Regular Fit à la finition brossée'],
    description:
      "Pull en maille douce à la finition brossée, enrichie d'une touche de laine. Modèle avec bande côtelée autour de l'encolure ronde.",
    price: '29.99',
    currency: 'EUR',
    expect: { category: 'Knitwear', id: 'dl-601', type: 'EXACT MATCH' },
  },
  {
    n: 8,
    ...HM,
    label: 'H&M — T-shirt Relaxed Fit en interlock',
    url: 'https://www2.hm.com/fr_fr/productpage.1351218002.html',
    pathname: '/fr_fr/productpage.1351218002.html',
    // hasVariant[0] on this page is "Crème"; the URL's article code
    // 1351218002 resolves to "Noir". Reading the first variant was the bug.
    colourVariant: 'Noir',
    colourLabel: 'Noir',
    title: 'T-shirt Relaxed Fit en interlock - Noir - HOMME | H&M FR',
    name: 'T-shirt Relaxed Fit en interlock',
    material: 'Coton',
    audience: 'male',
    crumbs: ['HM.com', 'Homme', 'T-Shirts', 'Manches courtes', 'T-shirt Relaxed Fit en interlock'],
    price: '15.99',
    currency: 'EUR',
    expect: { category: 'T-Shirts', id: 'dl-701', type: 'EXACT MATCH' },
  },
  {
    n: 9,
    ...MANGO,
    label: 'Mango — T-shirt 100 % coton regular-fit',
    url: 'https://shop.mango.com/fr/fr/p/homme/t-shirts/basiques/t-shirt-100-coton-regular-fit/37064462/01/00',
    pathname: '/fr/fr/p/homme/t-shirts/basiques/t-shirt-100-coton-regular-fit/37064462/01/00',
    title: 'T-shirt 100 % coton regular-fit - Homme | MANGO France métropolitaine',
    name: 'T-shirt 100 % coton regular-fit - Homme',
    colourLabel: 'Blanc',
    description:
      'Confectionnée en tissu 100 % coton, cette pièce à la coupe regular fit présente un col rond. Il présente des ouvertures latérales.',
    price: '25.99',
    expect: { category: 'T-Shirts', id: 'dl-801', type: 'EXACT MATCH' },
  },
];

// A page the catalogue deliberately does not cover, to prove the strict filter.
export const OFF_CATALOGUE = {
  ...ZARA,
  label: 'Zara — Leather Ankle Boots (not in the catalogue)',
  url: 'https://www.zara.com/fr/en/leather-ankle-boots-p12345678.html',
  pathname: '/fr/en/leather-ankle-boots-p12345678.html',
  title: 'LEATHER ANKLE BOOTS - Black | ZARA France',
  name: 'LEATHER ANKLE BOOTS',
  description: 'Ankle boots made of leather. Block heel. Side zip fastening.',
  price: '89.95',
};

