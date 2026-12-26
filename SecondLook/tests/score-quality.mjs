/**
 * tests/score-quality.mjs — how good is the local scorer, and how fast.
 *
 * Runs the ten ground-truth products in resale-data/targets.json through
 * lib/score.js and reports recall@1/@3/@10 and MRR against their planted
 * matches, plus the wall time of loadIndex() and of a single rank() call.
 *
 *   node tests/score-quality.mjs [--weights=tokens,brand,colour,material]
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESALE = path.resolve(ROOT, '..');

globalThis.fetch = async (u) => ({
  ok: true,
  status: 200,
  json: async () => JSON.parse(await readFile(String(u), 'utf8')),
});

const { loadIndex, rank, indexSize } = await import(`file://${ROOT}/lib/score.js`);
// targets.json predates the flat categories, so its "Women's Outerwear" would
// now be filtered to nothing. Fold the gender out before scoring — the ground
// truth being measured is which listings come back, not how they are labelled.
const FLATTEN = {
  "Men's Knitwear": 'Knitwear', "Women's Knitwear": 'Knitwear',
  "Men's Outerwear": 'Outerwear', "Women's Outerwear": 'Outerwear',
};
const GENDER_OF = {
  "Men's Knitwear": "Men's", "Men's Outerwear": "Men's",
  "Women's Knitwear": "Women's", "Women's Outerwear": "Women's",
};
const targets = JSON.parse(await readFile(path.join(RESALE, 'targets.json'), 'utf8')).targets.map(
  (t) => ({ ...t, gender: GENDER_OF[t.category] ?? null, category: FLATTEN[t.category] ?? t.category })
);

const t0 = performance.now();
await loadIndex(path.join(ROOT, 'data/listings.json'));
const loadMs = performance.now() - t0;

const rows = [];
let rankTotal = 0;

for (const target of targets) {
  const strong = new Set(target.expected_match_ids ?? []);
  const near = new Set(target.expected_near_match_ids ?? []);

  const t = performance.now();
  const hits = rank(target, 10);
  rankTotal += performance.now() - t;

  const ranks = [...strong]
    .map((id) => hits.findIndex((h) => h.id === id) + 1)
    .map((r) => (r === 0 ? Infinity : r));
  const bestRank = Math.min(...ranks);

  rows.push({
    id: target.id,
    brand: target.brand,
    bestRank,
    found: ranks.filter(Number.isFinite).length,
    expected: strong.size,
  });

  console.log('─'.repeat(92));
  console.log(`${target.id}  ${target.brand} — ${target.name_en}  (${target.category} · ${target.gender ?? '—'} · ${target.colour})`);
  console.log(`  tokens: ${hits[0]?.query_tokens ?? ''}`);
  for (const [i, h] of hits.slice(0, 5).entries()) {
    const mark = strong.has(h.id) ? '✓' : near.has(h.id) ? '~' : ' ';
    const s = h.signals;
    console.log(
      `  ${mark} ${String(i + 1).padStart(2)}. ${h.score.toFixed(3)}  ${h.id}  ` +
        `${`${h.brand} · ${h.colour} ${h.subcategory}`.padEnd(40).slice(0, 40)}  ` +
        `tok ${s.tokens.toFixed(3)} brand ${s.brand} col ${s.colour.padEnd(8)} mat ${s.material}${s.gender_mismatch ? ' GENDER-X' : ''}`
    );
  }
}

const n = rows.length;
const at = (k) => rows.filter((r) => r.bestRank <= k).length;
const mrr = rows.reduce((s, r) => s + (Number.isFinite(r.bestRank) ? 1 / r.bestRank : 0), 0) / n;

console.log('═'.repeat(92));
console.log(`  corpus        ${indexSize()} listings`);
console.log(`  recall@1      ${at(1)}/${n}`);
console.log(`  recall@3      ${at(3)}/${n}`);
console.log(`  recall@10     ${at(10)}/${n}`);
console.log(`  MRR           ${mrr.toFixed(3)}`);
console.log(`  both planted  ${rows.reduce((s, r) => s + r.found, 0)}/${rows.reduce((s, r) => s + r.expected, 0)}`);
console.log('');
console.log(`  loadIndex()   ${loadMs.toFixed(1)} ms  (fetch + parse + tokenise + IDF)`);
console.log(`  rank()        ${(rankTotal / n).toFixed(2)} ms average over ${n} queries`);

const weak = rows.filter((r) => r.bestRank > 1);
if (weak.length) {
  console.log(`\n  not top-1 (${weak.length}/${n}):`);
  for (const r of weak) {
    console.log(`    ${r.id} ${r.brand} — ${Number.isFinite(r.bestRank) ? `best rank #${r.bestRank}` : 'missed'}`);
  }
}
console.log('');
