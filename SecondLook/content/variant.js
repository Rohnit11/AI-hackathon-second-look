/**
 * content/variant.js — which colourway is the shopper actually looking at.
 *
 * Loaded as a classic content script BEFORE content/extract.js, which is why it
 * hangs its exports off globalThis rather than using ESM: MV3 does not support
 * module content scripts declaratively. Everything here is a PURE function over
 * plain data — extract.js does the DOM reading and hands the results in — so
 * tests/variant-colour.mjs can drive the same code with no browser.
 *
 * THE RULE: read the SELECTED variant, never the first one.
 *
 * Every source below was checked against the live sites, and they do not agree
 * about which one is trustworthy:
 *
 *   H&M   JSON-LD ProductGroup, 185 hasVariant entries on productpage.1309974005.
 *         The GROUP CARRIES NO `color` AT ALL, so `{...variant, ...group}` left
 *         hasVariant[0]'s colour standing: "Noir". The URL's article code
 *         1309974005 identifies the colourway exactly — variant skus are
 *         <group 1309974><colour 005><size 013> — and resolves to "Bleu denim".
 *         Nine distinct colour codes on that one product.
 *
 *   Zara  No JSON-LD at all, no colour meta. document.title carries the colour
 *         and IS correct on a cold load — but it DOES NOT UPDATE when the
 *         shopper clicks a different swatch. Measured: after clicking Charcoal
 *         the URL gained ?v1=545461699 and the swatch read "Charcoal" while
 *         document.title still said "Mid-blue", and still did nine seconds
 *         later. The swatch was right in both states. This is the case that
 *         makes the title a LAST resort rather than a first one.
 *
 *   Mango No JSON-LD, and no colour in document.title either. Its swatches are
 *         plain links and the selected one is not marked at all, so there is
 *         nothing to read there — but switching colourway is a full navigation
 *         (/37047884/57/00 -> /99/00) and the rendered "Choisissez une couleur"
 *         label re-renders with it. Verified: 57 -> "Bleu nuit", 99 -> "Noir".
 *
 * So no single source covers all three, and the ordering is not arbitrary:
 * structured-and-keyed-to-the-URL beats live DOM state beats rendered text
 * beats the page title. lib/normalise.js applies that order; this file only
 * supplies the readers.
 */

(() => {
  if (globalThis.SL_VARIANT) return;

  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

  // -------------------------------------------------------------------------
  // 1. The JSON-LD variant the URL points at
  // -------------------------------------------------------------------------

  /**
   * Digit runs in the path, longest first — H&M's "1309974005" out of
   * /fr_fr/productpage.1309974005.html, and any similar article code elsewhere.
   */
  function urlCodes(pathname) {
    const runs = String(pathname ?? '').match(/\d{6,}/g) ?? [];
    return [...new Set(runs)].sort((a, b) => b.length - a.length);
  }

  /**
   * The colour of the variant this URL identifies, or null.
   *
   * Deliberately returns null unless the answer is UNAMBIGUOUS: the matching
   * variants must all agree on one colour. A near-miss here is the original
   * bug in a new costume, and an unknown colour costs nothing in scoring
   * (lib/score.js treats it as a zero adjustment) while a wrong one actively
   * promotes the wrong listing.
   */
  function variantColour(variants, pathname) {
    const rows = (variants ?? []).filter((v) => v && v.sku != null && v.color);
    if (!rows.length) return null;

    for (const code of urlCodes(pathname)) {
      const hits = rows.filter((v) => String(v.sku).startsWith(code));
      if (!hits.length) continue;
      const colours = [...new Set(hits.map((v) => clean(v.color)))];
      return colours.length === 1 ? colours[0] : null;
    }
    return null;
  }

  /** The whole variant, so image and price come from the right colourway too. */
  function variantForUrl(variants, pathname) {
    const rows = (variants ?? []).filter((v) => v && v.sku != null);
    for (const code of urlCodes(pathname)) {
      const hit = rows.find((v) => String(v.sku).startsWith(code));
      if (hit) return hit;
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // 2. The selected swatch
  // -------------------------------------------------------------------------

  /**
   * How a swatch says it is the chosen one. Zara uses aria-current="true"
   * (and aria-current="false" on the others, which is why "present" is not
   * enough and the value has to be read). H&M uses aria-checked="true" on an
   * <a> whose href is the current product page.
   */
  const SELECTED_ATTRS = ['aria-current', 'aria-selected', 'aria-checked', 'aria-pressed'];

  // Matches BEM-ish state suffixes ("--is-selected", "--active") and standalone
  // state words. Anchored so "colour-selector" is not mistaken for "selected".
  const SELECTED_CLASS = /--(?:is-)?(?:selected|active|current)\b|(?:^|[\s_])(?:is-)?(?:selected|active|current)(?:[\s_]|$)/i;

  /**
   * @param {object} sw  a swatch descriptor, see describeSwatch in extract.js
   * @returns {string|null} which signal marked it, for the debug strip
   */
  function selectedVia(sw) {
    if (!sw) return null;
    for (const a of SELECTED_ATTRS) if (sw.attrs?.[a] === 'true') return a;
    if (sw.checked === true) return 'checked';
    if (SELECTED_CLASS.test(String(sw.className ?? ''))) return 'class';
    return null;
  }

  /**
   * The swatch's accessible name. Sites put the colour in different places:
   * H&M in aria-label, Zara in a nested .screen-reader-text span.
   *
   * Capped at 40 characters because a swatch that falls back to textContent can
   * otherwise swallow a whole panel of markup, and no colour name is that long.
   */
  function swatchName(sw) {
    if (!sw) return null;
    for (const c of [sw.ariaLabel, sw.title, sw.srText, sw.imgAlt, sw.text]) {
      const t = clean(c);
      if (t && t.length <= 40) return t;
    }
    return null;
  }

  /**
   * @returns {{colour: string, via: string}|null}
   *
   * Null when nothing is marked (Mango) AND null when more than one swatch
   * claims to be selected with different names — an ambiguous DOM is not
   * evidence, and guessing is what this whole file exists to stop.
   */
  function selectedSwatchColour(swatches) {
    const hits = (swatches ?? [])
      .map((sw) => ({ via: selectedVia(sw), colour: swatchName(sw) }))
      .filter((h) => h.via && h.colour);
    if (!hits.length) return null;

    const names = [...new Set(hits.map((h) => h.colour.toLowerCase()))];
    return names.length === 1 ? hits[0] : null;
  }

  // -------------------------------------------------------------------------
  // 3. The rendered colour label
  // -------------------------------------------------------------------------

  // "Choisissez une couleur" (Mango) and "COULEURS:" (H&M). The plural and the
  // colon both matter: the previous singular-only pattern missed H&M entirely.
  const LABEL_ONLY = /^(?:choisissez une couleur|choose a colou?r|couleurs?|colou?rs?)\s*:?\s*$/i;
  const LABEL_INLINE = /^(?:choisissez une couleur|choose a colou?r|couleurs?|colou?rs?)\s*:\s*(.+)$/i;

  /** A plausible colour name: short, has letters, is not a size grid. */
  const looksLikeColour = (s) => {
    const t = clean(s);
    return Boolean(t) && t.length <= 24 && /[a-zÀ-ſ]/i.test(t) && !/^\d+([/x]\d+)*$/.test(t);
  };

  function colourFromLines(lines) {
    const rows = (lines ?? []).map(clean);
    for (let i = 0; i < rows.length; i++) {
      const inline = rows[i].match(LABEL_INLINE);
      if (inline && looksLikeColour(inline[1])) return clean(inline[1]);
      if (LABEL_ONLY.test(rows[i]) && looksLikeColour(rows[i + 1])) return clean(rows[i + 1]);
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // 4. The colour slot in the page title — last resort, see the header
  // -------------------------------------------------------------------------

  const TAIL_NOISE = /^(hommes?|femmes?|men|mens|man|women|womens|woman|kids?|enfants?|unisex|adulte|junior)$/i;

  function titleColourSlot(title, productName) {
    const t = String(title ?? '');
    const name = clean(productName);
    if (!t || !name) return null;

    const head = t.split('|')[0].trim();
    const norm = (x) => x.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!norm(head).startsWith(norm(name))) return null;

    const rest = head.slice(name.length).replace(/^[\s\-–—:]+/, '');
    if (!rest) return null;

    // Split on the template's " - " separator, not on any hyphen: a colour name
    // can contain one, and "Mid-blue" split bare gave back "Mid".
    const colour = rest.split(/\s+[-–—]\s+/).filter(Boolean).find((p) => !TAIL_NOISE.test(p.trim()));
    return colour && colour.length <= 32 ? colour.trim() : null;
  }

  globalThis.SL_VARIANT = {
    urlCodes,
    variantColour,
    variantForUrl,
    selectedVia,
    swatchName,
    selectedSwatchColour,
    colourFromLines,
    titleColourSlot,
  };
})();
