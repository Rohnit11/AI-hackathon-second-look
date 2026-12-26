/**
 * content/extract.js — reads the product off a retail page.
 *
 * Extraction only. Nothing here knows about the corpus taxonomy: it pulls the
 * rawest honest fields it can find and hands them to the service worker, which
 * owns the mapping. That split matters because the mapping changes often and
 * content scripts are the most awkward thing in the extension to reload.
 *
 * Three sources, in the order CONTEXT.md specifies:
 *   1. schema.org JSON-LD  — <script type="application/ld+json">
 *   2. og: / product: meta tags
 *   3. document.title plus the largest image on the page
 *
 * They are not exclusive. JSON-LD usually wins on name and brand while og:
 * often has the better image, so each field is filled from the first source
 * that has it and `sources` records which ones contributed.
 */

(() => {
  if (window.__secondLookInjected) return;
  window.__secondLookInjected = true;

  // These sites paint the product after the URL changes. Re-read on a curve
  // rather than once, and stop as soon as the payload stops changing.
  //
  // The length IS the retry count; there used to be a separate MAX_RETRIES
  // constant that happened to agree with it, which is one edit away from an
  // off-by-one that silently stops the last attempt from reporting anything.
  const RETRY_MS = [0, 250, 700, 1400, 2500, 4000];

  // -------------------------------------------------------------------------
  // JSON-LD
  // -------------------------------------------------------------------------

  const asArray = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
  const typesOf = (node) => asArray(node?.['@type']).map((t) => String(t).toLowerCase());

  /** Walks @graph and nested arrays so a Product buried three levels down is found. */
  function* walkLd(node, depth = 0) {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
      for (const n of node) yield* walkLd(n, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    yield node;
    for (const key of ['@graph', 'itemListElement', 'mainEntity', 'hasVariant', 'isVariantOf']) {
      if (node[key]) yield* walkLd(node[key], depth + 1);
    }
  }

  function readJsonLd() {
    const nodes = [];
    for (const el of document.querySelectorAll('script[type="application/ld+json"]')) {
      let parsed;
      try {
        // Some sites emit trailing commas or raw newlines inside strings. One
        // bad block must not take the others down.
        parsed = JSON.parse(el.textContent);
      } catch {
        continue;
      }
      for (const n of walkLd(parsed)) nodes.push(n);
    }

    // H&M publishes a ProductGroup with the real fields on the group and a
    // hasVariant array of bare Products underneath. The variant carries the
    // image, the price and the COLOUR; the group carries no colour at all.
    //
    // This used to fold in hasVariant[0], which is how a shopper looking at
    // productpage.1309974005 ("Bleu denim") was shown Black: the first of that
    // product's 185 variants is the 003/Noir colourway, and with no `color` on
    // the group to override it, `{...variant, ...group}` left Noir standing.
    //
    // The URL's article code names the colourway exactly — variant skus are
    // <group><colour><size>, so 1309974005 matches 1309974005*. When it cannot
    // be resolved the colour is left NULL rather than guessed from position;
    // an unknown colour is a zero adjustment in lib/score.js, a wrong one
    // promotes the wrong listing.
    const group = nodes.find((n) => typesOf(n).includes('productgroup'));
    const plain = nodes.find((n) => typesOf(n).includes('product'));
    const variants = group ? asArray(group.hasVariant) : [];
    const variant = group ? SL_VARIANT.variantForUrl(variants, location.pathname) : null;
    const variantColour = group ? SL_VARIANT.variantColour(variants, location.pathname) : null;
    const product = group ? { ...variant, ...group } : plain;
    const breadcrumb = nodes.find((n) => typesOf(n).includes('breadcrumblist'));

    const crumbs = breadcrumb
      ? asArray(breadcrumb.itemListElement)
          .map((li) => li?.name ?? li?.item?.name ?? li?.item?.['@id'] ?? '')
          .filter(Boolean)
      : [];

    if (!product) return { found: false, crumbs };

    const offer = asArray(product.offers ?? variant?.offers).flatMap((o) =>
      typesOf(o).includes('aggregateoffer') ? asArray(o.offers).concat(o) : [o]
    )[0];

    const imageOf = (img) => {
      const first = asArray(img)[0];
      if (!first) return null;
      return typeof first === 'string' ? first : (first.url ?? first.contentUrl ?? null);
    };

    const nameOf = (v) => (typeof v === 'string' ? v : (v?.name ?? null));

    return {
      found: true,
      isGroup: Boolean(group),
      variantCount: variants.length,
      variantMatched: Boolean(variant),
      crumbs,
      name: product.name ?? null,
      brand: nameOf(product.brand),
      // On a group this is the URL-matched variant's colour or nothing. Only a
      // plain Product (no variants to choose between) may state it directly.
      colour: group ? variantColour : (product.color ?? product.colour ?? null),
      variantColour,
      material: nameOf(product.material) ?? null,
      description: product.description ?? null,
      category: nameOf(product.category) ?? null,
      image: imageOf(product.image ?? variant?.image),
      sku: product.sku ?? product.mpn ?? product.productID ?? product.productGroupID ?? null,
      price: offer?.price ?? offer?.lowPrice ?? offer?.priceSpecification?.price ?? null,
      currency: offer?.priceCurrency ?? offer?.priceSpecification?.priceCurrency ?? null,
      audience: nameOf(product.audience) ?? product.audience?.suggestedGender ?? null,
      size: product.size ?? null,
    };
  }

  // -------------------------------------------------------------------------
  // og: / product: meta
  // -------------------------------------------------------------------------

  const meta = (...names) => {
    for (const n of names) {
      const el =
        document.querySelector(`meta[property="${n}"]`) ||
        document.querySelector(`meta[name="${n}"]`) ||
        document.querySelector(`meta[itemprop="${n}"]`);
      const v = el?.getAttribute('content')?.trim();
      if (v) return v;
    }
    return null;
  };

  // Mango and H&M put the whole page title in og:title — product, colour,
  // gender, site name, country. Everything after the first pipe is the site's
  // own furniture and is pure noise in the query tokens; everything before it
  // is the part a resale listing might echo.
  const beforePipe = (s) => (s ? s.split('|')[0].trim() || s.trim() : s);

  function readMeta() {
    const type = meta('og:type');
    return {
      found: Boolean(meta('og:title') || meta('og:image')),
      isProduct: /product/i.test(type ?? ''),
      name: beforePipe(meta('og:title', 'twitter:title')),
      brand: meta('og:brand', 'product:brand', 'brand'),
      colour: meta('product:color', 'og:color', 'color'),
      material: meta('product:material', 'material'),
      description: meta('og:description', 'twitter:description', 'description'),
      image: meta('og:image:secure_url', 'og:image', 'twitter:image', 'image'),
      price: meta('product:price:amount', 'og:price:amount', 'price'),
      currency: meta('product:price:currency', 'og:price:currency', 'priceCurrency'),
    };
  }

  // -------------------------------------------------------------------------
  // Read off the rendered page
  //
  // Zara and Mango publish no price meta tag and no JSON-LD at all, so on two
  // of the three demo brands the only price is the one drawn on screen.
  // -------------------------------------------------------------------------

  const PRICE_RE = /(\d{1,4}[.,]\d{2})\s*(?:EUR|€|GBP|£)|(?:EUR|€|£)\s*(\d{1,4}[.,]\d{2})/;

  function readPriceFromText() {
    const text = document.body?.innerText ?? '';
    // The first price on a product page is the product's. Anything further
    // down is a cross-sell or a delivery threshold.
    const m = text.match(PRICE_RE);
    if (!m) return null;
    return (m[1] ?? m[2]).replace(',', '.');
  }

  /**
   * The colour slot in a page title.
   *
   * Zara, H&M and Mango all build document.title from the same template:
   *
   *   "RELAXED FIT WOOL BLEND COAT - Brown | ZARA France"
   *   "Regular Jeans - Bleu denim - HOMME | H&M FR"
   *
   * That is a fixed position, not prose — which is why it gets high confidence
   * rather than the low confidence given to a colour word merely spotted
   * somewhere in the title. The guard is that the title must actually begin
   * with the product name; when it does not, the template does not hold and
   * this returns null rather than handing back the wrong fragment.
   *
   * Getting this right matters more than it looks. Read as low-confidence text
   * the colour is discounted in scoring, and on the Zara wool coat page that
   * discount was enough to let an adjacent-colour coat outrank the exactly
   * right one.
   */
  const readTitleColourSlot = (productName) => SL_VARIANT.titleColourSlot(document.title, productName);

  /**
   * The colour stated in rendered text, under a "Choisissez une couleur" /
   * "COULEURS:" label.
   *
   * This is the ONLY source that works on Mango: it publishes no JSON-LD, puts
   * no colour in document.title, and does not mark its selected swatch. What it
   * does do is make each colourway a real URL, so switching one reloads the page
   * and this label re-renders with it. Verified live on the same product:
   * /37047884/57/00 reads "Bleu nuit", /99/00 reads "Noir".
   */
  function readColourLabel() {
    return SL_VARIANT.colourFromLines((document.body?.innerText ?? '').split('\n'));
  }

  // -------------------------------------------------------------------------
  // The selected swatch
  // -------------------------------------------------------------------------

  /**
   * Anything interactive that sits in something calling itself a colour or
   * swatch control. Deliberately loose: the decision about which one is
   * SELECTED, and what it is called, lives in content/variant.js and is tested
   * there. This half only has to find the candidates.
   */
  const SWATCH_HINT = /colou?r|couleur|swatch/i;
  const attrOf = (el, n) => el.getAttribute(n) ?? '';

  function looksLikeSwatch(el) {
    const own = `${el.className || ''} ${attrOf(el, 'data-qa-action')} ${attrOf(el, 'data-testid')} ${attrOf(el, 'name')}`;
    if (SWATCH_HINT.test(own)) return true;
    // Zara puts the hint on the wrapping .product-detail-color-item, not on the
    // button, so look up a few levels before giving up.
    let p = el.parentElement;
    for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
      if (SWATCH_HINT.test(`${p.className || ''} ${attrOf(p, 'data-testid')}`)) return true;
    }
    return false;
  }

  const SR_TEXT =
    '.screen-reader-text, .sr-only, .visually-hidden, [class*="screen-reader" i], [class*="sr-only" i], [class*="visually-hidden" i]';

  /** A real Element flattened into the plain shape content/variant.js expects. */
  const describeSwatch = (el) => ({
    className: String(el.className || ''),
    attrs: {
      'aria-current': el.getAttribute('aria-current'),
      'aria-selected': el.getAttribute('aria-selected'),
      'aria-checked': el.getAttribute('aria-checked'),
      'aria-pressed': el.getAttribute('aria-pressed'),
    },
    checked: el.checked === true,
    ariaLabel: el.getAttribute('aria-label'),
    title: el.getAttribute('title'),
    srText: el.querySelector(SR_TEXT)?.textContent ?? null,
    imgAlt: el.querySelector('img[alt]')?.getAttribute('alt') ?? null,
    text: el.textContent,
  });

  /**
   * The colour of the swatch the page says is chosen.
   *
   * The one source that survives a colourway switch WITHOUT a page load, which
   * is exactly where document.title fails: clicking Charcoal on the Zara flare
   * jeans leaves the title reading "Mid-blue" indefinitely while the swatch
   * flips to aria-current="true" on Charcoal straight away.
   */
  function readSelectedSwatch() {
    const els = [...document.querySelectorAll('button, a[href], input[type="radio"], [role="radio"], [role="option"]')];
    const hit = SL_VARIANT.selectedSwatchColour(els.filter(looksLikeSwatch).map(describeSwatch));
    return hit ? hit.colour : null;
  }

  // -------------------------------------------------------------------------
  // Last resort: title + the biggest image that is plausibly the product
  // -------------------------------------------------------------------------

  function readFallback() {
    const h1 = document.querySelector('h1')?.textContent?.trim();

    // Rendered area beats intrinsic size: hero product shots are the largest
    // thing on the page, sprites and logos are not.
    let best = null;
    let bestArea = 0;
    for (const img of document.images) {
      const r = img.getBoundingClientRect();
      const area = r.width * r.height;
      const src = img.currentSrc || img.src;
      if (!src || src.startsWith('data:')) continue;
      if (r.width < 120 || r.height < 120) continue;
      if (/logo|icon|sprite|placeholder|pixel/i.test(src)) continue;
      if (area > bestArea) {
        bestArea = area;
        best = src;
      }
    }

    // Breadcrumbs only — never the top-level section tabs.
    //
    // Zara marks one of its WOMAN / MAN / KIDS tabs with aria-selected="true"
    // on every product page, and on a cold load it is always WOMAN: verified on
    // three products, two of which came straight out of man-outerwear and
    // man-knitwear. Reading that would label every Zara page women's, which is
    // worse than knowing nothing. A breadcrumb describes the product; a nav tab
    // describes the site.
    const crumbs = [...document.querySelectorAll('nav[aria-label*="readcrumb" i] a, .breadcrumb a, [class*="readcrumb"] a')]
      .map((a) => a.textContent.trim())
      .filter(Boolean)
      .slice(0, 8);

    return {
      found: Boolean(h1 || document.title),
      name: h1 || document.title?.replace(/\s*[|\-–—]\s*[^|\-–—]*$/, '').trim() || null,
      image: best,
      crumbs,
    };
  }

  // -------------------------------------------------------------------------
  // Merge
  // -------------------------------------------------------------------------

  const pick = (...vals) => vals.find((v) => v != null && String(v).trim() !== '') ?? null;

  // A product page on each demo brand has a recognisable URL. It is the only
  // honest signal left on Mango, where og:type says "article" and there is no
  // JSON-LD, and it keeps a category page from ever being treated as a product.
  const PRODUCT_URL = [
    [/(^|\.)zara\.com$/, /-p\d{6,}\.html/],
    [/(^|\.)hm\.com$/, /\/productpage\.\d+\.html/],
    [/(^|\.)mango\.com$/, /\/p\/[^/]+\/[^/]+\//],
  ];

  const urlLooksLikeProduct = () =>
    PRODUCT_URL.some(([host, pathRe]) => host.test(location.hostname) && pathRe.test(location.pathname));

  function extract() {
    const ld = readJsonLd();
    const og = readMeta();
    const fb = readFallback();
    const textPrice = readPriceFromText();
    const colourLabel = readColourLabel();
    const colourSwatch = readSelectedSwatch();

    const sources = [];
    if (ld.found) sources.push(ld.isGroup ? 'json-ld (ProductGroup)' : 'json-ld');
    if (og.found) sources.push('og');
    if (!ld.found && !og.isProduct) sources.push('page text');

    const name = pick(ld.name, og.name, fb.name);
    if (!name) return null;

    // "Is this a product page at all?"
    //
    // Four signals, because no two of the three demo brands agree. Zara: og:type
    // is "product", no JSON-LD. H&M: JSON-LD ProductGroup, but og:type is
    // "website". Mango: no JSON-LD, og:type is "article", no price meta — only
    // the URL shape and the price on screen.
    const looksLikeProduct =
      ld.found || og.isProduct || urlLooksLikeProduct() || Boolean(pick(ld.price, og.price, textPrice));

    return {
      url: location.href,
      hostname: location.hostname,
      pathname: location.pathname,
      title: document.title || null,
      looksLikeProduct,
      sources,
      // Raw, exactly as the page stated it. Normalisation happens in the worker.
      name,
      brand: pick(ld.brand, og.brand),
      colour: pick(ld.colour, og.colour),
      // Further colour sources, kept separate so the worker can rank them by
      // how much each is worth rather than mixing them into one field.
      // Ordered by trust in lib/normalise.js, not here. Kept apart so the
      // debug strip can say which one actually decided the colour.
      colourVariant: ld.variantColour ?? null,
      colourSwatch,
      colourLabel,
      colourSlot: readTitleColourSlot(name),
      material: pick(ld.material, og.material),
      description: pick(ld.description, og.description),
      pageCategory: ld.category,
      audience: ld.audience,
      crumbs: (ld.crumbs?.length ? ld.crumbs : fb.crumbs) ?? [],
      image: pick(ld.image, og.image, fb.image),
      price: pick(ld.price, og.price, textPrice),
      currency: pick(ld.currency, og.currency),
      sku: ld.sku,
      extractedAt: Date.now(),
    };
  }

  // -------------------------------------------------------------------------
  // When to extract
  // -------------------------------------------------------------------------

  let lastSent = '';
  let runToken = 0;

  // Every colour source, not just the merged one. A Zara colourway switch keeps
  // the same url+name and only moves the swatch, so a key without it would make
  // send() drop the re-scan as a duplicate and leave the panel on the old colour.
  const identity = (p) =>
    p
      ? [p.url, p.name, p.colour, p.colourVariant, p.colourSwatch, p.colourLabel, p.colourSlot, p.image]
          .map((v) => v ?? '')
          .join('|')
      : '';

  function send(product) {
    chrome.runtime
      .sendMessage({ type: 'SL_PRODUCT', product })
      .catch(() => {
        // The worker can be asleep or mid-restart. Nothing to do here: the
        // panel asks for the current product when it opens, and the next
        // navigation retries anyway.
      });
  }

  /**
   * Re-reads on a decaying schedule after a navigation, because on these sites
   * the URL changes well before the JSON-LD for the new product exists. Stops
   * early once two consecutive reads agree.
   */
  function scheduleExtract(why) {
    const token = ++runToken;
    let stable = 0;
    let previous = '';
    // The last thing extract() threw, if it ever did. NOT swallowed: it is
    // reported when the curve runs out, because an extractor that throws on a
    // site whose markup moved is exactly the failure worth seeing, and the old
    // behaviour was to throw inside a setTimeout where nobody would.
    let lastError = null;

    RETRY_MS.forEach((delay, i) => {
      setTimeout(() => {
        if (token !== runToken) return; // superseded by a newer navigation

        const isLast = i === RETRY_MS.length - 1;

        let product = null;
        try {
          product = extract();
        } catch (err) {
          lastError = err;
          console.error('[SecondLook] extract() threw', err);
        }

        const id = identity(product);

        if (!product) {
          // The curve is exhausted. Say which kind of nothing this is: a page
          // with no product on it is normal, an extractor that threw is not,
          // and the panel must never be left waiting on either.
          if (isLast && lastError && lastSent !== 'threw') {
            lastSent = 'threw';
            send({
              url: location.href,
              hostname: location.hostname,
              pathname: location.pathname,
              title: document.title || null,
              looksLikeProduct: false,
              extractionError: String(lastError?.message ?? lastError),
              attempts: RETRY_MS.length,
              extractedAt: Date.now(),
              why,
            });
            return;
          }
          if (isLast && !lastError && lastSent !== 'none') {
            lastSent = 'none';
            send(null);
          }
          return;
        }

        if (id === previous) stable++;
        previous = id;

        if (id !== lastSent) {
          lastSent = id;
          send({ ...product, why });
        }
        if (stable >= 1) runToken++; // settled — cancel the remaining retries
      }, delay);
    });
  }

  // Full loads.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => scheduleExtract('load'), { once: true });
  } else {
    scheduleExtract('load');
  }

  // Soft navigations. Four overlapping signals, because no single one of them
  // fires on all seven target sites:
  //
  //   navigation API   — the modern signal; not in every Chrome the demo might run on
  //   popstate         — back/forward only
  //   href poll        — catches pushState from the page's own world, which an
  //                      isolated-world monkey-patch of history cannot see
  //   SL_RENAVIGATE    — chrome.webNavigation, relayed by the service worker
  //
  // Duplicates are free: scheduleExtract cancels the run it supersedes and
  // send() drops anything identical to what already went out.
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener('navigate', () => scheduleExtract('navigation-api'));
  }
  window.addEventListener('popstate', () => scheduleExtract('popstate'));
  window.addEventListener('hashchange', () => scheduleExtract('hashchange'));

  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      scheduleExtract('href-poll');
    }
  }, 400);

  // Auto-open, best effort. chrome.sidePanel.open() needs a user gesture and
  // there is no API that opens a panel just because a tab navigated. The first
  // real interaction on a target page is relayed to the worker and used as that
  // gesture. Chrome accepts it in current versions; it is not contractual, so
  // nothing depends on it working — the toolbar icon is the guaranteed path.
  const requestPanel = () => {
    chrome.runtime.sendMessage({ type: 'SL_REQUEST_PANEL' }).catch(() => {});
  };
  window.addEventListener('pointerdown', requestPanel, { once: true, capture: true });
  window.addEventListener('keydown', requestPanel, { once: true, capture: true });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'SL_RENAVIGATE') {
      scheduleExtract('webNavigation');
      sendResponse({ ok: true });
    }
    if (msg?.type === 'SL_RESCAN') {
      lastSent = '';
      scheduleExtract('rescan');
      sendResponse({ ok: true });
    }
    return false;
  });
})();
