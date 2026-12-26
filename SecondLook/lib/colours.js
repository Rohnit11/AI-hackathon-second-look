/**
 * COLOUR_NEIGHBOURS, copied verbatim from resale-data/generate-seed.js.
 *
 * It lives in a CommonJS file the extension cannot import, so it is duplicated
 * here rather than re-derived. If the seed generator's palette changes, this
 * file has to change with it — nothing checks that automatically.
 */
export const COLOUR_NEIGHBOURS = {
  Camel: ['Beige', 'Oatmeal', 'Stone'],
  Beige: ['Camel', 'Oatmeal', 'Stone'],
  Ecru: ['Cream', 'Off White', 'Oatmeal'],
  Cream: ['Ecru', 'Off White', 'Oatmeal'],
  'Off White': ['Cream', 'Ecru'],
  Black: ['Charcoal'],
  Charcoal: ['Black', 'Grey Marl'],
  'Grey Marl': ['Charcoal', 'Stone'],
  Navy: ['Charcoal', 'Ice Blue'],
  'Chocolate Brown': ['Rust', 'Taupe', 'Camel'],
  Khaki: ['Sage', 'Forest Green'],

  // Added with the denim and t-shirt categories. Same rule as the rest: a
  // neighbour is a shade a shopper would accept as "close enough", not a
  // colour-wheel fact. Washed Black sits next to Black because a faded black
  // jean and a black jean are the same purchase.
  'Mid Blue': ['Indigo', 'Light Wash', 'Navy'],
  Indigo: ['Mid Blue', 'Navy', 'Washed Black'],
  'Light Wash': ['Mid Blue', 'Ice Blue'],
  'Washed Black': ['Black', 'Charcoal', 'Indigo'],
  White: ['Off White', 'Cream', 'Ecru'],
};
