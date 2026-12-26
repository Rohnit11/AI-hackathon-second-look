/**
 * present.js — turns a ranked hit into the things the card actually shows.
 *
 * None of this feeds back into ranking. lib/score.js has no absolute threshold
 * and this file does not introduce one; it only decides how to describe a hit
 * that has already been placed. When Gemini answers, its match_type,
 * confidence and reason replace the local ones — see applyVerdicts().
 */

const LABELS = {
  exact: 'EXACT MATCH',
  colour: 'SAME MODEL DIFFERENT COLOUR',
  close: 'CLOSE ALTERNATIVE',
};

const FROM_GEMINI = {
  EXACT_MATCH: 'exact',
  SAME_MODEL_DIFFERENT_COLOUR: 'colour',
  CLOSE_ALTERNATIVE: 'close',
};

/**
 * The local badge.
 *
 * "Same silhouette" is subcategory equality, which is the only structured
 * handle on garment shape either side has. Gemini, when it answers, is reading
 * the titles and can do better than this.
 */
export function matchType(product, hit) {
  const sameShape =
    product.subcategory &&
    hit.subcategory &&
    String(product.subcategory).toLowerCase() === String(hit.subcategory).toLowerCase();

  if (!sameShape) return { key: 'close', label: LABELS.close };
  if (hit.colour_match === 'exact') return { key: 'exact', label: LABELS.exact };
  return { key: 'colour', label: LABELS.colour };
}

export function geminiMatchType(type) {
  const key = FROM_GEMINI[type];
  return key ? { key, label: LABELS[key] } : null;
}

/**
 * Confidence bar, 0-100, from the local score.
 *
 * Display only. The weights in score.js put a strong hit around 1.0-1.3 and a
 * filler candidate around 0.3-0.5; measured over the ten ground-truth products
 * the top-10 pool runs 0.13 to 1.34 with a median of 0.48, so the bar is
 * stretched over 0.20 to 1.25. It is not a probability, and nothing is hidden
 * for scoring low.
 */
const CONF_FLOOR = 0.2;
const CONF_CEIL = 1.25;

export function confidence(hit) {
  const raw = (hit.score - CONF_FLOOR) / (CONF_CEIL - CONF_FLOOR);
  return Math.max(3, Math.min(100, Math.round(raw * 100)));
}

/** Percentage off the retailer's price, or null when we cannot say. */
export function saving(product, hit) {
  const was = Number(product.price ?? hit.original_price_estimate);
  const now = Number(hit.price);
  if (!Number.isFinite(was) || !Number.isFinite(now) || was <= 0 || now >= was) return null;
  return Math.round((1 - now / was) * 100);
}

const COLOUR_PHRASE = {
  exact: (c) => `the same ${String(c).toLowerCase()}`,
  adjacent: (c) => `a close shade of ${String(c).toLowerCase()}`,
  distant: (c) => `a different colour to the ${String(c).toLowerCase()} you are viewing`,
  unknown: () => 'an unlisted colour',
};

/**
 * The local one-line reason.
 *
 * Built from the signals the scorer actually used, so it can never claim
 * something the ranking did not see. Gemini replaces this when it answers, and
 * this is what every Gemini failure path falls back to — which is why it has to
 * read well on its own rather than being a placeholder.
 */
export function reason(product, hit) {
  const bits = [];
  const type = matchType(product, hit);

  if (type.key === 'exact') {
    bits.push(`Same ${String(hit.subcategory).toLowerCase()} in ${COLOUR_PHRASE.exact(hit.colour)}`);
  } else if (type.key === 'colour') {
    bits.push(
      `Same ${String(hit.subcategory).toLowerCase()}, in ${(COLOUR_PHRASE[hit.colour_match] ?? COLOUR_PHRASE.unknown)(product.colour ?? hit.colour)}`
    );
  } else {
    bits.push(`${hit.subcategory ?? 'Similar piece'} with a comparable cut and weight`);
  }

  if (hit.brand && product.brand && String(hit.brand).toLowerCase() === String(product.brand).toLowerCase()) {
    bits.push('same brand');
  } else if (hit.brand) {
    bits.push(`by ${hit.brand}`);
  }

  if (hit.material && hit.material !== 'Unspecified') bits.push(String(hit.material).toLowerCase());

  return bits.join(', ') + '.';
}

/** How the filter behaved, phrased for a human. Shown in the debug strip. */
export function stageNote(stage) {
  switch (stage) {
    case 'category':
      return 'filtered to the same category';
    case 'backfill':
      return 'topped up from outside the filter';
    case 'none':
      return 'no filter — the page did not map onto a corpus category';
    default:
      return stage || '—';
  }
}

// ---------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------

/** The purely local card set, in local rank order. */
export function decorate(product, hits) {
  return hits.map((hit) => ({
    ...hit,
    match_type: matchType(product, hit),
    confidence: confidence(hit),
    saving_pct: saving(product, hit),
    reason: reason(product, hit),
    verified: false,
  }));
}

/**
 * Rewrites the local cards with Gemini's verdicts: its ordering (already
 * sorted by match_type then confidence), its labels, its reasons.
 *
 * Anything Gemini did not return a verdict for is dropped, because it either
 * said NOT_RELEVANT or gave a row that failed validation — both mean "do not
 * show this". The caller keeps the local set if that leaves nothing.
 */
export function applyVerdicts(cards, verdicts) {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const out = [];

  for (const verdict of verdicts) {
    const card = byId.get(verdict.id);
    if (!card) continue;
    const type = geminiMatchType(verdict.match_type);
    if (!type) continue;

    out.push({
      ...card,
      match_type: type,
      confidence: Math.max(3, Math.min(100, Math.round(verdict.confidence * 100))),
      reason: verdict.reason || card.reason,
      local_confidence: card.confidence,
      local_match_type: card.match_type,
      verified: true,
    });
  }
  return out;
}

/**
 * What the AI pass actually changed, for the caption under the toggle.
 *
 * `removed` is straightforward: anything in the local set with no surviving
 * verdict, which is either a NOT_RELEVANT or a row that failed validation.
 *
 * `reordered` counts only the survivors, and only against each other — a card
 * that moved up purely because four rows above it were dropped has not been
 * reordered, it has been promoted by subtraction, and calling that a reorder
 * would overstate what the model did. So both lists are reduced to the
 * surviving ids and compared position by position.
 */
export function describeDelta(local, ai) {
  if (!Array.isArray(local) || !Array.isArray(ai)) return null;

  const survivors = new Set(ai.map((c) => c.id));
  const removed = local.filter((c) => !survivors.has(c.id)).length;

  const localOrder = local.filter((c) => survivors.has(c.id)).map((c) => c.id);
  const aiOrder = ai.map((c) => c.id);
  const reordered = aiOrder.reduce((n, id, i) => n + (localOrder[i] === id ? 0 : 1), 0);

  const parts = [];
  if (removed) parts.push(`removed ${removed} irrelevant result${removed === 1 ? '' : 's'}`);
  if (reordered) parts.push(`reordered ${reordered}`);

  return {
    removed,
    reordered,
    kept: ai.length,
    caption: parts.length ? `AI ${parts.join(' and ')}` : `AI kept all ${ai.length} in the same order`,
  };
}
