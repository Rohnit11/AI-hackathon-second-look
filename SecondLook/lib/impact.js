/**
 * impact.js — the numbers behind the footer.
 *
 * PROVENANCE, because a footer that cites a source has to be right about it:
 *
 *   CO2  Real figures, read off ADEME's own calculator at impactco2.fr
 *        (Habillement): T-shirt en coton 6,43 kg CO2e, Chemise en coton 13,2,
 *        Jeans 25,1, Pull en laine 56,7, Manteau 101. One figure per catalogue
 *        category, picked from whichever ADEME garment the category actually
 *        is — a jeans page shows the jeans figure, not a jumper's.
 *
 *        Buying second hand avoids a new garment being made, so the avoided
 *        footprint is taken as the whole manufacturing figure. That is the
 *        standard framing for resale impact and it is an upper bound: it
 *        ignores the transport of the second-hand item.
 *
 *   WATER Estimated, NOT from ADEME. ADEME publishes a water figure for a
 *        cotton T-shirt (>2000 L) and for jeans (7000-10000 L) but not for
 *        coats or wool knitwear, and wool's water profile is nothing like
 *        cotton's. Denim and T-Shirts below use the bottom of ADEME's own
 *        published ranges; Outerwear and Knitwear are order-of-magnitude
 *        placeholders. The UI marks every water figure with a "~" and credits
 *        ADEME for CO2 only.
 */

export const IMPACT = {
  Denim: { co2Kg: 25.1, waterL: 7000, ademeLabel: 'Jeans', waterSourced: true },
  'T-Shirts': { co2Kg: 6.43, waterL: 2000, ademeLabel: 'T-shirt en coton', waterSourced: true },
  Knitwear: { co2Kg: 56.7, waterL: 2500, ademeLabel: 'Pull en laine', waterSourced: false },
  Outerwear: { co2Kg: 101, waterL: 4000, ademeLabel: 'Manteau', waterSourced: false },
};

/**
 * @param {string|null} category  a catalogue category
 * Falls back to the T-shirt figures — the smallest of the four — so an
 * unrecognised category can only ever understate the claim.
 */
export function impactFor(category) {
  return IMPACT[category] ?? IMPACT['T-Shirts'];
}

export const IMPACT_SOURCE = {
  co2: 'ADEME · impactco2.fr',
  water: 'estimate',
  waterSourced: 'ADEME, low end of the published range',
};
